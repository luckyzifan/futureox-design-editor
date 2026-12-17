//! Frame-scoped immutable resources and exact binary scene transport.
//! Old FGPK JSON/image-table variants are replaced by one FGSC protocol.
//! Pose requests may wrap that packet in an FGSZ LZ4 envelope. The decoded
//! scene stays the FGSC payload; compression never changes geometry.
use super::{
    GpuPath, GpuScene, Paint, frame_wire,
    scene_plan::{FlatScene, ScenePlan},
};
use serde::Serialize;
use std::{
    borrow::Borrow,
    collections::{BTreeMap, HashMap, HashSet, hash_map::RandomState},
    hash::{BuildHasher, Hash, Hasher},
    sync::Arc,
};
/// Hash once at the immutable producer boundary. Map growth, LRU removal and
/// insertion then hash only this small descriptor. Equality still compares
/// every byte, including in the event of a digest collision.
#[derive(Clone)]
struct Key {
    kind: u8,
    digest: u64,
    data: Arc<[u8]>,
}
impl PartialEq for Key {
    fn eq(&self, other: &Self) -> bool {
        self.kind == other.kind
            && self.digest == other.digest
            && (Arc::ptr_eq(&self.data, &other.data) || *self.data == *other.data)
    }
}
impl Eq for Key {}
impl Hash for Key {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.kind.hash(state);
        self.digest.hash(state);
    }
}
trait KeyLookup {
    fn kind(&self) -> u8;
    fn digest(&self) -> u64;
    fn data(&self) -> &[u8];
}
impl KeyLookup for Key {
    fn kind(&self) -> u8 {
        self.kind
    }
    fn digest(&self) -> u64 {
        self.digest
    }
    fn data(&self) -> &[u8] {
        &self.data
    }
}
struct BorrowedKey<'a> {
    kind: u8,
    digest: u64,
    data: &'a [u8],
}
impl KeyLookup for BorrowedKey<'_> {
    fn kind(&self) -> u8 {
        self.kind
    }
    fn digest(&self) -> u64 {
        self.digest
    }
    fn data(&self) -> &[u8] {
        self.data
    }
}
impl Hash for dyn KeyLookup + '_ {
    fn hash<H: Hasher>(&self, state: &mut H) {
        self.kind().hash(state);
        self.digest().hash(state);
    }
}
impl PartialEq for dyn KeyLookup + '_ {
    fn eq(&self, other: &Self) -> bool {
        self.kind() == other.kind()
            && self.digest() == other.digest()
            && self.data() == other.data()
    }
}
impl Eq for dyn KeyLookup + '_ {}
impl<'a> Borrow<dyn KeyLookup + 'a> for Key {
    fn borrow(&self) -> &(dyn KeyLookup + 'a) {
        self
    }
}
struct ChildrenSource<'a>(&'a [String], &'a HashMap<&'a str, u32>);
impl Serialize for ChildrenSource<'_> {
    fn serialize<S: serde::ser::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeSeq;
        let mut seq = serializer.serialize_seq(Some(self.0.len()))?;
        for id in self.0 {
            seq.serialize_element(&(id, self.1.get(id.as_str()).copied()))?;
        }
        seq.end()
    }
}
struct Entry {
    id: u32,
    age: u64,
    bytes: usize,
    key: Key,
}
struct SemanticEntry {
    id: u32,
    key: Vec<u8>,
    charge: usize,
    transfer_id: u32,
}
type StaticRequest = ((u64, bool, bool), String);
#[cfg(any(not(target_arch = "wasm32"), test))]
fn source_request_key(
    revision: (u64, bool, bool),
    fields: &serde_json::Value,
) -> Result<StaticRequest, String> {
    let object = fields
        .as_object()
        .ok_or("Render options must be an object")?;
    let semantic = object
        .iter()
        .filter(|(key, _)| key.as_str() != "frameResources")
        .collect::<BTreeMap<_, _>>();
    Ok((revision, packet_request_key(&semantic, fields)?))
}
fn packet_request_key(
    fields: &BTreeMap<&String, &serde_json::Value>,
    request: &serde_json::Value,
) -> Result<String, String> {
    // The receiver must advertise the layout of any cached packet again.
    // Acknowledgement ranges themselves never enter an identity or key.
    serde_json::to_string(&(
        curve_programs_requested(Some(request)),
        child_lists_requested(Some(request)),
        fields,
    ))
    .map_err(|e| e.to_string())
}
fn curve_programs_requested(request: Option<&serde_json::Value>) -> bool {
    request
        .and_then(|value| value.get("frameResources"))
        .and_then(|value| value.get("curvePrograms"))
        .and_then(serde_json::Value::as_bool)
        == Some(true)
}

const CURVE_RESOURCE: u8 = 4;
const CHILD_LIST_RESOURCE: u8 = 5;

fn child_lists_requested(request: Option<&serde_json::Value>) -> bool {
    request
        .and_then(|r| r.get("frameResources"))
        .and_then(|r| r.get("childLists"))
        .and_then(serde_json::Value::as_bool)
        == Some(true)
}
const MAX_CURVE_WORDS: usize = 8_000_000;
const MAX_CURVE_SPANS: usize = 8192;

fn read_le_u32(buf: &[u8], offset: usize) -> Option<u32> {
    Some(u32::from_le_bytes(
        buf.get(offset..offset.checked_add(4)?)?.try_into().ok()?,
    ))
}
/// Only the native launch environment may opt in. Receiver fields never
/// select the experiment, and an unscoped packet has no plan cache.
fn flat_scene_plan_enabled() -> bool {
    #[cfg(not(target_arch = "wasm32"))]
    {
        static ENABLED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
        *ENABLED.get_or_init(|| std::env::var("CORE_NATIVE_FLAT_SCENE_PLAN").as_deref() == Ok("1"))
    }
    #[cfg(target_arch = "wasm32")]
    false
}

struct FlatPlan {
    roots: Vec<String>,
    order: Vec<String>,
    bytes: Arc<[u8]>,
    charge: usize,
}

impl FlatPlan {
    fn new(roots: Vec<String>, order: Vec<String>, bytes: Arc<[u8]>) -> Self {
        // The plan payload shares the Arc already charged with the frame.
        let charge = [&roots, &order]
            .into_iter()
            .fold(size_of::<Self>(), |sum, ids| {
                let slots = ids.capacity().saturating_mul(size_of::<String>());
                ids.iter().fold(sum.saturating_add(slots), |bytes, id| {
                    bytes.saturating_add(id.capacity())
                })
            });
        Self {
            roots,
            order,
            bytes,
            charge,
        }
    }
}

enum PacketPlan {
    // A newly classified flat plan is owned: move its vectors into the
    // witness. Only general plans share storage with the scene cache.
    Flat(ScenePlan),
    Shared(Arc<ScenePlan>),
    Reused(Box<FlatPlan>),
}

impl PacketPlan {
    fn prepare(scene: &GpuScene, flat: bool, previous: Option<Box<FlatPlan>>) -> Self {
        if flat {
            let previous = previous.filter(|plan| plan.roots == scene.roots);
            let order = previous.as_ref().map(|plan| plan.order.as_slice());
            if let Some((scene, same_order)) = FlatScene::classify(scene, order) {
                if same_order && let Some(plan) = previous {
                    return Self::Reused(plan);
                }
                return Self::Flat(scene.plan());
            }
        }
        Self::Shared(scene.cached_scene_plan())
    }

    fn source_order(&self) -> Result<&[String], String> {
        match self {
            Self::Flat(plan) => plan.source_order.as_deref().map_err(Clone::clone),
            Self::Shared(plan) => plan.source_order.as_deref().map_err(Clone::clone),
            Self::Reused(plan) => Ok(&plan.order),
        }
    }
}

#[cfg_attr(target_arch = "wasm32", allow(dead_code))]
struct EncodedFrame {
    flat_plan: Option<Box<FlatPlan>>,
    key: StaticRequest,
    prefix: Vec<u8>,
    resources: Vec<(u32, u8, Arc<[u8]>)>,
    resource_bounds: Option<(u32, u32)>,
    resource_wire_bytes: usize,
    charge: usize,
    sequence_offset: usize,
    sequence: u32,
    nodes: usize,
    authored_nodes: usize,
    resolved_nodes: usize,
}
fn acknowledged_ranges(
    scope: &str,
    request: Option<&serde_json::Value>,
) -> Result<Vec<(u32, u32)>, String> {
    let acknowledged = request.and_then(|r| r.get("frameResources"));
    if scope.is_empty()
        || acknowledged
            .and_then(|v| v.get("scope"))
            .and_then(|v| v.as_str())
            != Some(scope)
    {
        return Ok(vec![]);
    }
    let values = acknowledged
        .and_then(|v| v.get("ranges"))
        .and_then(|v| v.as_array())
        .ok_or("Invalid frame resource acknowledgement")?;
    let mut ranges = Vec::with_capacity(values.len());
    let mut previous = 0;
    for pair in values {
        let pair = pair
            .as_array()
            .filter(|v| v.len() == 2)
            .ok_or("Invalid frame resource range")?;
        let a = pair[0]
            .as_u64()
            .filter(|n| *n > 0 && *n <= u32::MAX as u64)
            .ok_or("Invalid frame resource ID")? as u32;
        let b = pair[1]
            .as_u64()
            .filter(|n| *n <= u32::MAX as u64)
            .ok_or("Invalid frame resource ID")? as u32;
        if a > b || a <= previous {
            return Err("Overlapping frame resource ranges".into());
        }
        previous = b;
        ranges.push((a, b));
    }
    Ok(ranges)
}
fn known(ranges: &[(u32, u32)], id: u32) -> bool {
    let at = ranges.partition_point(|&(a, _)| a <= id);
    at > 0 && id <= ranges[at - 1].1
}

fn append_geometry(bytes: &mut Vec<u8>, words: &[f32]) {
    #[cfg(target_endian = "little")]
    bytes.extend_from_slice(bytemuck::cast_slice(words));
    #[cfg(target_endian = "big")]
    for word in words {
        bytes.extend_from_slice(&word.to_le_bytes());
    }
}

fn curve_span(path: &GpuPath) -> Option<(usize, usize)> {
    if let Some(area) = &path.area {
        Some((area.first as usize * 4, area.count as usize * 4))
    } else {
        path.analytic
            .as_ref()
            .map(|analytic| (analytic.first as usize * 4, analytic.count as usize * 16))
    }
}

fn path_meshes(node: &super::GpuNode) -> impl Iterator<Item = &GpuPath> {
    std::iter::once(&node.fill)
        .chain(node.strokes.iter().map(|stroke| &stroke.path))
        .chain(
            node.source_filter_field
                .iter()
                .flat_map(|field| field.channels().map(|mesh| &mesh.path)),
        )
}

/// Only a complete partition can replace the packed curve buffer. Program
/// boundaries remain stable when a preceding rotated path changes length.
fn curve_partition(scene: &GpuScene) -> Option<Vec<(usize, usize)>> {
    if !(1..=MAX_CURVE_WORDS).contains(&scene.curves.len()) {
        return None;
    }
    let mut spans: Vec<_> = scene
        .nodes
        .values()
        .flat_map(path_meshes)
        .chain(scene.shadow_spread_paths.values())
        .filter_map(curve_span)
        .filter(|&(_, count)| count != 0)
        .collect();
    spans.sort_unstable();
    spans.dedup();
    // The decoder limits the number of span references, including repeated
    // resource IDs. Preserve the original inline words when this table cannot
    // be represented. Shared references to one span still count only once.
    if spans.len() > MAX_CURVE_SPANS {
        return None;
    }
    let mut end = 0;
    for &(first, count) in &spans {
        if first != end {
            return None;
        }
        end = first.checked_add(count)?;
    }
    (end == scene.curves.len()).then_some(spans)
}

fn curve_resources_requested(request: Option<&serde_json::Value>) -> bool {
    request
        .and_then(|value| value.get("frameResources"))
        .and_then(|value| value.get("curvePrograms"))
        .and_then(serde_json::Value::as_bool)
        == Some(true)
}

fn scene_lz4_requested(request: Option<&serde_json::Value>) -> bool {
    request
        .and_then(|value| value.get("frameResources"))
        .and_then(|value| value.get("sceneLz4"))
        .and_then(serde_json::Value::as_bool)
        == Some(true)
}

fn curve_u16_requested(request: Option<&serde_json::Value>) -> bool {
    request
        .and_then(|value| value.get("frameResources"))
        .and_then(|value| value.get("curveU16"))
        .and_then(serde_json::Value::as_bool)
        == Some(true)
}

/// Exact integers in `0..=65535` become little-endian `u16`s. Any other word,
/// including signed zero, keeps the original `f32` bits by declining the pack.
fn try_u16_payload(bytes: &[u8]) -> Result<Option<Vec<u8>>, String> {
    if bytes.len() < 32 || bytes.len() % 4 != 0 {
        return Ok(None);
    }
    let mut out = Vec::with_capacity(bytes.len() / 2);
    for (index, chunk) in bytes.chunks_exact(4).enumerate() {
        if index % 4096 == 0 {
            crate::render_cancellation::checkpoint()?;
        }
        let word = f32::from_le_bytes(chunk.try_into().unwrap());
        if !word.is_finite() || !(0. ..=65535.).contains(&word) {
            return Ok(None);
        }
        let narrow = word as u16;
        if (narrow as f32).to_bits() != word.to_bits() {
            return Ok(None);
        }
        out.extend(narrow.to_le_bytes());
    }
    Ok(Some(out))
}

const LANE_BODY_MIN_WORDS: usize = 2048;
const LANE_RANGE_LIMIT: usize = 8192;

fn program_word_len(words: &[u16]) -> Option<usize> {
    if words.len() < 4 {
        return None;
    }
    match words[0] {
        2 if words[1] == 0 && words[2] == 0 && words[3] == 0 => Some(4),
        1 | 4 if words.len() >= 28 => Some(28),
        0 | 3 => {
            if words[1] != 1 {
                return None;
            }
            let samples: usize = if words[0] == 3 { 4 } else { 8 };
            let width = words[2] as usize;
            let height = words[3] as usize;
            if width == 0 || width > 8192 || height == 0 || height > 16384 {
                return None;
            }
            let header = 4usize.checked_add(height.checked_mul(samples)?.checked_mul(4)?)?;
            if words.len() < header {
                return None;
            }
            let mut end = header;
            for row in 0..height.checked_mul(samples)? {
                let at = 4 + row * 4;
                if at + 4 > header {
                    return None;
                }
                let count = words[at + 1] as usize;
                if count == 0 {
                    continue;
                }
                if count > 4096 {
                    return None;
                }
                let start = (words[at] as usize).checked_mul(4)?;
                if start < header {
                    return None;
                }
                let span_end = start.checked_add(count.checked_mul(12)?)?;
                if span_end > words.len() {
                    return None;
                }
                end = end.max(span_end);
            }
            Some(end)
        }
        _ => None,
    }
}

fn lane_plane(bytes: &mut [u8]) {
    if bytes.len() < 2 || bytes.len() % 2 != 0 {
        return;
    }
    let words = bytes.len() / 2;
    let groups = words / 12;
    let mut laned = vec![0u16; words];
    for index in 0..groups * 12 {
        let lane = index % 12;
        let group = index / 12;
        laned[lane * groups + group] = u16::from_le_bytes([bytes[index * 2], bytes[index * 2 + 1]]);
    }
    for tail in 0..(words % 12) {
        let index = groups * 12 + tail;
        laned[index] = u16::from_le_bytes([bytes[index * 2], bytes[index * 2 + 1]]);
    }
    for (index, word) in laned.iter().enumerate() {
        bytes[index] = *word as u8;
        bytes[words + index] = (*word >> 8) as u8;
    }
}

#[cfg(test)]
fn unlane_unplane(src: &[u8], dst: &mut [u8]) {
    let words = src.len() / 2;
    let mut laned = vec![0u16; words];
    for index in 0..words {
        laned[index] = u16::from_le_bytes([src[index], src[words + index]]);
    }
    let groups = words / 12;
    for index in 0..groups * 12 {
        let lane = index % 12;
        let group = index / 12;
        let word = laned[lane * groups + group];
        dst[index * 2..index * 2 + 2].copy_from_slice(&word.to_le_bytes());
    }
    for tail in 0..(words % 12) {
        let index = groups * 12 + tail;
        dst[index * 2..index * 2 + 2].copy_from_slice(&laned[index].to_le_bytes());
    }
}

#[cfg(test)]
fn restore_lane_ranges(bytes: &mut [u8], ranges: &[(u32, u32)]) -> Result<(), String> {
    if bytes.len() % 2 != 0 {
        return Err("Invalid packed curve lane".into());
    }
    let words = bytes.len() / 2;
    let mut next = 0u32;
    let saved = bytes.to_vec();
    for &(start, len) in ranges {
        let end = start.checked_add(len).ok_or("Invalid packed curve lane")?;
        if start < next || len == 0 || end as usize > words {
            return Err("Invalid packed curve lane".into());
        }
        let at = start as usize * 2;
        let n = len as usize * 2;
        unlane_unplane(&saved[at..at + n], &mut bytes[at..at + n]);
        next = end;
    }
    Ok(())
}

fn sample_lane_shrinks(body: &[u8]) -> bool {
    let groups = (body.len() / 2).min(LANE_BODY_MIN_WORDS) / 12;
    let sample_n = groups * 12 * 2;
    if sample_n < 64 || sample_n > body.len() {
        return false;
    }
    let plain = 8 + lz4_flex::compress_prepend_size(&body[..sample_n]).len();
    let mut sample = body[..sample_n].to_vec();
    lane_plane(&mut sample);
    let packed = 8 + lz4_flex::compress_prepend_size(&sample).len();
    packed * 20 < plain * 19
}

/// Permute large high-entropy span bodies so LZ4 sees whole lanes. The
/// returned ranges are the only words that changed. `Ok(None)` keeps every
/// byte: the buffer is not a complete program sequence.
fn plan_span_lanes(bytes: &mut [u8]) -> Result<Option<Vec<(u32, u32)>>, String> {
    if bytes.len() % 2 != 0 {
        return Ok(None);
    }
    let mut words = Vec::with_capacity(bytes.len() / 2);
    for (index, chunk) in bytes.chunks_exact(2).enumerate() {
        if index % 8192 == 0 {
            crate::render_cancellation::checkpoint()?;
        }
        words.push(u16::from_le_bytes([chunk[0], chunk[1]]));
    }
    let mut cursor = 0usize;
    let mut bodies = Vec::new();
    while cursor < words.len() {
        if bodies.len() > LANE_RANGE_LIMIT {
            return Ok(None);
        }
        let Some(len) = program_word_len(&words[cursor..]) else {
            return Ok(None);
        };
        if len == 0 || cursor.checked_add(len) != Some(cursor + len) || cursor + len > words.len() {
            return Ok(None);
        }
        let kind = words[cursor];
        if kind == 0 || kind == 3 {
            let samples: usize = if kind == 3 { 4 } else { 8 };
            let header = 4 + words[cursor + 3] as usize * samples * 4;
            if header < len {
                bodies.push((cursor + header, len - header));
            }
        }
        cursor += len;
    }
    if cursor != words.len() {
        return Ok(None);
    }
    let mut ranges = Vec::new();
    for (start, len) in bodies {
        crate::render_cancellation::checkpoint()?;
        if len < LANE_BODY_MIN_WORDS || ranges.len() == LANE_RANGE_LIMIT {
            continue;
        }
        let wide = words[start..start + len]
            .iter()
            .filter(|word| **word >= 256)
            .count();
        if wide * 2 < len {
            continue;
        }
        let at = start * 2;
        let end = at + len * 2;
        if end > bytes.len() || !sample_lane_shrinks(&bytes[at..end]) {
            continue;
        }
        lane_plane(&mut bytes[at..end]);
        ranges.push((
            u32::try_from(start).map_err(|_| "GPU frame too large")?,
            u32::try_from(len).map_err(|_| "GPU frame too large")?,
        ));
    }
    Ok(Some(ranges))
}

fn append_lane_directory(out: &mut Vec<u8>, ranges: &[(u32, u32)]) {
    out.extend_from_slice(&(ranges.len() as u32).to_le_bytes());
    for &(start, len) in ranges {
        out.extend_from_slice(&start.to_le_bytes());
        out.extend_from_slice(&len.to_le_bytes());
    }
}

fn read_lane_directory(bytes: &[u8]) -> Option<(usize, Vec<(u32, u32)>)> {
    if bytes.len() < 4 {
        return None;
    }
    let count = u32::from_le_bytes(bytes[..4].try_into().ok()?) as usize;
    if count == 0 || count > LANE_RANGE_LIMIT {
        return None;
    }
    let size = 4usize.checked_add(count.checked_mul(8)?)?;
    if bytes.len() < size {
        return None;
    }
    let mut ranges = Vec::with_capacity(count);
    for index in 0..count {
        let at = 4 + index * 8;
        ranges.push((
            u32::from_le_bytes(bytes[at..at + 4].try_into().ok()?),
            u32::from_le_bytes(bytes[at + 4..at + 8].try_into().ok()?),
        ));
    }
    Some((size, ranges))
}

fn pack_fgcu(data: &[u8]) -> Result<Option<Vec<u8>>, String> {
    if data.starts_with(b"FGCU") {
        return Ok(None);
    }
    let Some(mut payload) = try_u16_payload(data)? else {
        return Ok(None);
    };
    let ranges = plan_span_lanes(&mut payload)?.unwrap_or_default();
    let version = if ranges.is_empty() { 1u32 } else { 2 };
    let mut out = Vec::with_capacity(16 + ranges.len() * 8 + payload.len() + 3);
    out.extend_from_slice(b"FGCU");
    out.extend_from_slice(&version.to_le_bytes());
    let count = u32::try_from(data.len() / 4).map_err(|_| "GPU frame too large")?;
    out.extend_from_slice(&count.to_le_bytes());
    if version == 2 {
        append_lane_directory(&mut out, &ranges);
    }
    out.extend_from_slice(&payload);
    while out.len() % 4 != 0 {
        out.push(0);
    }
    Ok((out.len() < data.len()).then_some(out))
}

/// Rewrite curve words after the canonical FGSC is built. Version 1 stays the
/// cached scene. Version 2 stores inline curve words as interleaved `u16`.
/// Version 3 keeps that `u16` stream and records span bodies stored as lanes.
/// Kind-4 curve resources use an `FGCU` block. Every form expands to the same
/// `f32` bits.
fn repack_scene_curves(packet: Vec<u8>) -> Result<Vec<u8>, String> {
    if packet.len() < 24 || &packet[..4] != b"FGSC" {
        return Ok(packet);
    }
    let Some(version) = read_le_u32(&packet, 4) else {
        return Ok(packet);
    };
    if version != 1 {
        return Ok(packet);
    }
    let (Some(meta), Some(nv), Some(nc), Some(payload)) = (
        read_le_u32(&packet, 8).map(|v| v as usize),
        read_le_u32(&packet, 12).map(|v| v as usize),
        read_le_u32(&packet, 16).map(|v| v as usize),
        read_le_u32(&packet, 20).map(|v| v as usize),
    ) else {
        return Ok(packet);
    };
    let Some(start) = 24usize
        .checked_add(meta)
        .and_then(|n| n.checked_add(3))
        .map(|n| n & !3)
    else {
        return Ok(packet);
    };
    let Some(inline_bytes) = nc.checked_mul(4) else {
        return Ok(packet);
    };
    let Some(geom_end) = start
        .checked_add(nv.saturating_mul(4))
        .and_then(|n| n.checked_add(inline_bytes))
    else {
        return Ok(packet);
    };
    if geom_end.checked_add(payload) != Some(packet.len()) || geom_end > packet.len() {
        return Ok(packet);
    }
    let inline = &packet[geom_end - inline_bytes..geom_end];
    let (packed_inline, lane_ranges) = match try_u16_payload(inline)? {
        Some(mut packed) => {
            let ranges = plan_span_lanes(&mut packed)?.unwrap_or_default();
            while packed.len() % 4 != 0 {
                packed.push(0);
            }
            let shrunk = packed.len() < inline.len();
            (shrunk.then_some(packed), ranges)
        }
        None => (None, Vec::new()),
    };
    let inline_version = if packed_inline.is_some() && !lane_ranges.is_empty() {
        3u32
    } else {
        u32::from(packed_inline.is_some() as u8 + 1)
    };
    let mut resources = Vec::new();
    let mut cursor = geom_end;
    let mut resource_shrunk = false;
    while cursor < packet.len() {
        let Some(len) = read_le_u32(&packet, cursor.saturating_add(5)).map(|v| v as usize) else {
            return Ok(packet);
        };
        let next = cursor
            .checked_add(9)
            .and_then(|n| n.checked_add(len))
            .filter(|n| *n <= packet.len());
        let Some(next) = next else { return Ok(packet) };
        let kind = packet[cursor + 4];
        let data = &packet[cursor + 9..next];
        if kind == CURVE_RESOURCE {
            if let Some(packed) = pack_fgcu(data)? {
                let packed_len = u32::try_from(packed.len()).map_err(|_| "GPU frame too large")?;
                resources.extend_from_slice(&packet[cursor..cursor + 5]);
                resources.extend_from_slice(&packed_len.to_le_bytes());
                resources.extend_from_slice(&packed);
                resource_shrunk = true;
                cursor = next;
                continue;
            }
        }
        resources.extend_from_slice(&packet[cursor..next]);
        cursor = next;
    }
    if packed_inline.is_none() && !resource_shrunk {
        return Ok(packet);
    }
    let inline_out = packed_inline.as_deref().unwrap_or(inline);
    let payload_len = u32::try_from(resources.len()).map_err(|_| "GPU frame too large")?;
    let directory = if inline_version == 3 {
        4 + lane_ranges.len() * 8
    } else {
        0
    };
    let mut out = Vec::with_capacity(
        geom_end - inline_bytes + inline_out.len() + directory + resources.len(),
    );
    out.extend_from_slice(b"FGSC");
    out.extend_from_slice(&inline_version.to_le_bytes());
    out.extend_from_slice(&packet[8..20]);
    out.extend_from_slice(&payload_len.to_le_bytes());
    out.extend_from_slice(&packet[24..geom_end - inline_bytes]);
    out.extend_from_slice(inline_out);
    if inline_version == 3 {
        append_lane_directory(&mut out, &lane_ranges);
    }
    out.extend_from_slice(&resources);
    crate::render_cancellation::checkpoint()?;
    Ok(out)
}

#[cfg(not(target_arch = "wasm32"))]
fn packet_clock() -> Option<std::time::Instant> {
    Some(std::time::Instant::now())
}
#[cfg(target_arch = "wasm32")]
fn packet_clock() -> Option<std::time::Instant> {
    None
}
fn packet_millis(start: Option<std::time::Instant>) -> f64 {
    start
        .map(|start| start.elapsed().as_secs_f64() * 1000.)
        .unwrap_or(0.)
}

struct FgscInfo {
    geometry_bytes: usize,
    inline_curve_bytes: usize,
    inline_curve_wire_bytes: usize,
    curve_sent_bytes: usize,
    curve_logical_bytes: usize,
    node_sent_bytes: usize,
    image_sent_bytes: usize,
    plan_sent_bytes: usize,
}

fn fgcu_logical_bytes(data: &[u8]) -> Option<usize> {
    if data.len() < 12 || &data[..4] != b"FGCU" {
        return None;
    }
    let version = u32::from_le_bytes(data[4..8].try_into().ok()?);
    if version != 1 && version != 2 {
        return None;
    }
    let count = u32::from_le_bytes(data[8..12].try_into().ok()?) as usize;
    let directory = if version == 2 {
        read_lane_directory(&data[12..])?.0
    } else {
        0
    };
    let need = 12usize
        .checked_add(directory)?
        .checked_add(count.checked_mul(2)?)?;
    let padded = need.checked_add(3)? & !3;
    (data.len() == padded && data[need..].iter().all(|byte| *byte == 0))
        .then_some(count.checked_mul(4)?)
}

fn inspect_fgsc(packet: &[u8]) -> Option<FgscInfo> {
    if packet.len() < 24 || &packet[..4] != b"FGSC" {
        return None;
    }
    let version = u32::from_le_bytes(packet[4..8].try_into().ok()?);
    if version != 1 && version != 2 && version != 3 {
        return None;
    }
    let meta = u32::from_le_bytes(packet[8..12].try_into().ok()?) as usize;
    let nv = u32::from_le_bytes(packet[12..16].try_into().ok()?) as usize;
    let nc = u32::from_le_bytes(packet[16..20].try_into().ok()?) as usize;
    let payload = u32::from_le_bytes(packet[20..24].try_into().ok()?) as usize;
    let start = 24usize.checked_add(meta)?.checked_add(3)? & !3;
    let inline = nc.checked_mul(4)?;
    let inline_wire = if version == 2 || version == 3 {
        nc.checked_mul(2)?.checked_add(3)? & !3
    } else {
        inline
    };
    let vertices = nv.checked_mul(4)?;
    let mut at = start.checked_add(vertices)?.checked_add(inline_wire)?;
    if version == 3 {
        at = at.checked_add(read_lane_directory(packet.get(at..)?)?.0)?;
    }
    if at.checked_add(payload)? != packet.len() {
        return None;
    }
    let (mut curve_sent, mut curve_logical, mut node_sent, mut image_sent, mut plan_sent) =
        (0usize, 0usize, 0usize, 0usize, 0usize);
    while at < packet.len() {
        if packet.len() - at < 9 {
            return None;
        }
        let kind = packet[at + 4];
        let len = u32::from_le_bytes(packet[at + 5..at + 9].try_into().ok()?) as usize;
        let data_at = at.checked_add(9)?;
        at = data_at.checked_add(len)?;
        if at > packet.len() {
            return None;
        }
        match kind {
            1 => image_sent = image_sent.saturating_add(len),
            2 | CHILD_LIST_RESOURCE => node_sent = node_sent.saturating_add(len),
            3 => plan_sent = plan_sent.saturating_add(len),
            4 => {
                curve_sent = curve_sent.saturating_add(len);
                curve_logical = curve_logical.saturating_add(
                    fgcu_logical_bytes(&packet[data_at..data_at + len]).unwrap_or(len),
                );
            }
            _ => {}
        }
    }
    (at == packet.len()).then_some(FgscInfo {
        geometry_bytes: vertices.saturating_add(inline),
        inline_curve_bytes: inline,
        inline_curve_wire_bytes: inline_wire,
        curve_sent_bytes: curve_sent,
        curve_logical_bytes: curve_logical,
        node_sent_bytes: node_sent,
        image_sent_bytes: image_sent,
        plan_sent_bytes: plan_sent,
    })
}

/// Lossless envelope around one FGSC packet. Kept only when the wire shrinks.
/// The 8-byte header is `FGSZ`, little-endian version 1, then lz4_flex's
/// size-prepended block. Callers that do not ask, and packets that do not
/// shrink, stay plain FGSC.
fn compress_scene_packet(packet: Vec<u8>) -> Result<Vec<u8>, String> {
    const LIMIT: usize = 128 * 1024 * 1024;
    if packet.len() < 64 || packet.len() > LIMIT || !packet.starts_with(b"FGSC") {
        return Ok(packet);
    }
    crate::render_cancellation::checkpoint()?;
    let compressed = lz4_flex::compress_prepend_size(&packet);
    if compressed.len().saturating_add(8) >= packet.len() {
        return Ok(packet);
    }
    let mut out = Vec::with_capacity(8 + compressed.len());
    out.extend_from_slice(b"FGSZ");
    out.extend_from_slice(&1u32.to_le_bytes());
    out.extend_from_slice(&compressed);
    crate::render_cancellation::checkpoint()?;
    Ok(out)
}

fn append_resource(bytes: &mut Vec<u8>, id: u32, kind: u8, data: &[u8]) -> Result<(), String> {
    let length = u32::try_from(data.len()).map_err(|_| "Frame resource too large")?;
    bytes.extend_from_slice(&id.to_le_bytes());
    bytes.push(kind);
    bytes.extend_from_slice(&length.to_le_bytes());
    bytes.extend_from_slice(data);
    Ok(())
}
impl EncodedFrame {
    #[cfg(any(not(target_arch = "wasm32"), test))]
    fn discard_flat_plan(&mut self) {
        if let Some(plan) = self.flat_plan.take() {
            self.charge -= plan.charge;
        }
    }

    fn emit(&self, ranges: &[(u32, u32)]) -> Result<Vec<u8>, String> {
        crate::render_cancellation::checkpoint()?;
        // A cached prefix always has a zero payload header. One covering ACK
        // range certifies every entry, even when its IDs were minted out of order.
        if self.resource_bounds.is_none_or(|(lo, hi)| {
            let at = ranges.partition_point(|&(start, _)| start <= lo);
            at > 0 && hi <= ranges[at - 1].1
        }) {
            let bytes = self.prefix.clone();
            crate::render_cancellation::checkpoint()?;
            return Ok(bytes);
        }
        let mut payload_len = self.resource_wire_bytes;
        if !ranges.is_empty() {
            for (id, _, data) in &self.resources {
                crate::render_cancellation::checkpoint()?;
                if known(ranges, *id) {
                    payload_len -= 9 + data.len();
                }
            }
        }
        let payload = u32::try_from(payload_len).map_err(|_| "GPU frame too large")?;
        let mut bytes = Vec::with_capacity(
            self.prefix
                .len()
                .checked_add(payload_len)
                .ok_or("GPU frame too large")?,
        );
        bytes.extend_from_slice(&self.prefix);
        bytes[20..24].copy_from_slice(&payload.to_le_bytes());
        if payload != 0 {
            for (id, kind, data) in &self.resources {
                crate::render_cancellation::checkpoint()?;
                if known(ranges, *id) {
                    continue;
                }
                append_resource(&mut bytes, *id, *kind, data)?;
            }
        }
        crate::render_cancellation::checkpoint()?;
        Ok(bytes)
    }
}
#[derive(Default)]
pub(crate) struct FrameSceneContext {
    scope: String,
    binding: String,
    entries: HashMap<Key, Entry>,
    ages: BTreeMap<u64, Key>,
    bytes: usize,
    // Only transferable resources occupy the receiver's acknowledgement
    // ranges. Node/image comparison IDs live in their own scope-local space.
    next: u32,
    next_semantic: u32,
    clock: u64,
    frame: u32,
    frame_key: Option<String>,
    resource_hasher: RandomState,
    semantics: HashMap<String, SemanticEntry>,
    image_semantics: HashMap<Arc<str>, u32>,
    semantic_bytes: usize,
    semantic_hits: u64,
    // Numeric addresses are private lookup hints backed by the strong Arc key
    // in image_semantics. They are never dereferenced or accepted from callers.
    image_allocations: HashMap<usize, u32>,
    image_transfer_keys: HashMap<u32, Key>,
    image_transfer_sources: HashMap<u32, u32>,
    curve_transfer_keys: HashMap<u32, Key>,
    node_transfer_keys: HashMap<u32, Key>,
    last_curve_ids: Vec<u32>,
    clipped_pose_transport: bool,
    image_allocation_hits: u64,
    image_transfer_hits: u64,
    cached: Option<EncodedFrame>,
    flat_plan_enabled: bool,
    flat_plan_hits: u64,
    pending_request: Option<StaticRequest>,
    compilations: u64,
    reuses: u64,
    retention_limit: Option<usize>,
    // Native source revisits share the existing retention allowance. Entries
    // contain no document or GPU owner, only validated immutable wire data.
    source_history: std::collections::VecDeque<EncodedFrame>,
    source_history_bytes: usize,
    source_history_hits: u64,
    // Logical curve bytes of the scene that filled the static cache. Inline
    // poses leave this in place so a later drag can still account for blocks
    // the receiver has already confirmed.
    curve_word_bytes: usize,
    packet_compile_ms: f64,
    packet_encode_ms: f64,
    packet_scene_bytes: u64,
    packet_wire_bytes: u64,
    packet_geometry_bytes: u64,
    packet_wire_geometry_bytes: u64,
    packet_inline_curve_bytes: u64,
    packet_curve_sent_bytes: u64,
    packet_curve_omitted_bytes: u64,
    packet_vertex_bytes: u64,
    packet_node_resource_bytes: u64,
    packet_image_resource_bytes: u64,
    packet_plan_resource_bytes: u64,
    packet_resource_bytes: u64,
    #[cfg(test)]
    limit_override: Option<usize>,
}
impl FrameSceneContext {
    #[cfg(any(not(target_arch = "wasm32"), test))]
    pub(crate) fn clipped_pose_transport(&self) -> bool {
        self.clipped_pose_transport
    }
    fn limit(&self) -> usize {
        let host = crate::capacity::memory_budget_bytes().min(usize::MAX as u64) as usize;
        #[cfg(test)]
        let host = self.limit_override.unwrap_or(host);
        self.retention_limit.map_or(host, |limit| limit.min(host))
    }
    /// Optional cache handoff, never a wire-scope reset. Already emitted IDs
    /// remain immutable in receivers; evicted resources get fresh IDs on reuse.
    #[cfg(any(not(target_arch = "wasm32"), test))]
    pub(crate) fn limit_retention(&mut self, limit: Option<usize>) {
        self.retention_limit = limit;
        let limit = self.limit();
        if self.bytes() > limit
            && let Some(frame) = &mut self.cached
        {
            frame.discard_flat_plan();
        }
        while self.bytes() > limit && !self.source_history.is_empty() {
            self.evict_source_frame();
        }
        if self.bytes() <= limit {
            return;
        }
        self.cached = None;
        while self.bytes() > limit {
            let Some((_, key)) = self.ages.pop_first() else {
                break;
            };
            self.evict_transfer(&key);
        }
        if self.semantic_bytes > limit {
            self.semantics.clear();
            self.image_semantics.clear();
            self.image_allocations.clear();
            self.image_transfer_keys.clear();
            self.image_transfer_sources.clear();
            self.semantic_bytes = 0;
        }
    }
    pub(crate) fn bytes(&self) -> usize {
        self.bytes
            + self.semantic_bytes
            + self.cached.as_ref().map_or(0, |frame| frame.charge)
            + self.source_history_bytes
    }
    fn evict_source_frame(&mut self) {
        if let Some(frame) = self.source_history.pop_front() {
            self.source_history_bytes -= frame.charge;
        }
    }
    #[cfg(any(not(target_arch = "wasm32"), test))]
    pub(crate) fn clear_source_history(&mut self) {
        self.source_history.clear();
        self.source_history_bytes = 0;
    }
    #[cfg(any(not(target_arch = "wasm32"), test))]
    pub(crate) fn reuse_source(
        &mut self,
        revision: (u64, bool, bool),
        request: &str,
    ) -> Result<Option<(Vec<u8>, usize, usize, usize)>, String> {
        crate::render_cancellation::checkpoint()?;
        if self.source_history.is_empty() {
            return Ok(None);
        }
        let fields: serde_json::Value = serde_json::from_str(request).map_err(|e| e.to_string())?;
        let key = source_request_key(revision, &fields)?;
        let Some(index) = self
            .source_history
            .iter()
            .position(|frame| frame.key == key)
        else {
            return Ok(None);
        };
        let ranges = acknowledged_ranges(&self.scope, Some(&fields))?;
        let frame = &mut self.source_history[index];
        // An older camera must publish a fresh monotonic sequence. Consecutive
        // identical requests keep the established byte-identical shortcut.
        if frame.sequence != self.frame {
            self.frame = self
                .frame
                .checked_add(1)
                .ok_or("Frame sequence exhausted")?;
            frame.prefix[frame.sequence_offset..frame.sequence_offset + 8]
                .copy_from_slice(&f64::from(self.frame).to_le_bytes());
            frame.sequence = self.frame;
            self.frame_key = None;
        }
        let bytes = frame.emit(&ranges)?;
        let (compiled, authored, resolved) =
            (frame.nodes, frame.authored_nodes, frame.resolved_nodes);
        if let Some(frame) = self.source_history.remove(index) {
            self.source_history.push_back(frame);
        }
        self.source_history_hits += 1;
        Ok(Some((bytes, compiled, authored, resolved)))
    }
    #[cfg(any(not(target_arch = "wasm32"), test))]
    pub(crate) fn cached_scene_nodes(&self) -> Option<usize> {
        self.cached.as_ref().map(|frame| frame.nodes)
    }
    #[cfg(any(not(target_arch = "wasm32"), test))]
    pub(crate) fn retain_source(
        &mut self,
        revision: (u64, bool, bool),
        authored_nodes: usize,
        resolved_nodes: usize,
    ) {
        let Some(mut frame) = self.cached.take() else {
            return;
        };
        // A source replay entry only emits its already encoded packet.
        frame.discard_flat_plan();
        frame.authored_nodes = authored_nodes;
        frame.resolved_nodes = resolved_nodes;
        // replace the projection-local epoch with the complete source lineage;
        // this method is called only after demand closure and successful encode.
        frame.key.0 = revision;
        if frame.charge > self.limit() {
            return;
        }
        while self.source_history.len() >= 32
            || self.bytes().saturating_add(frame.charge) > self.limit()
        {
            if self.source_history.is_empty() {
                return;
            }
            self.evict_source_frame();
        }
        self.source_history_bytes += frame.charge;
        self.source_history.push_back(frame);
    }
    pub(crate) fn stats(&self) -> serde_json::Value {
        let mut stats = serde_json::json!({"compilations":self.compilations,"sameRequestHits":self.reuses,"semanticHits":self.semantic_hits,"semanticBytes":self.semantic_bytes,"bytes":self.bytes(),"limit":self.limit(),"limitSource":"trusted-host-memory",
            "imageAllocationHits":self.image_allocation_hits,"imageTransferHits":self.image_transfer_hits,
            "sourceReplayHits":self.source_history_hits,"sourceReplayEntries":self.source_history.len(),"sourceReplayBytes":self.source_history_bytes,
            "packet":{"compileMs":self.packet_compile_ms,"encodeMs":self.packet_encode_ms,"sceneBytes":self.packet_scene_bytes,"wireBytes":self.packet_wire_bytes,
                "geometryBytes":self.packet_geometry_bytes,"wireGeometryBytes":self.packet_wire_geometry_bytes,"inlineCurveBytes":self.packet_inline_curve_bytes,
                "curveSentBytes":self.packet_curve_sent_bytes,"curveOmittedBytes":self.packet_curve_omitted_bytes,
                "vertexBytes":self.packet_vertex_bytes,"curveResourceBytes":self.packet_curve_sent_bytes,
                "nodeResourceBytes":self.packet_node_resource_bytes,"imageResourceBytes":self.packet_image_resource_bytes,
                "planResourceBytes":self.packet_plan_resource_bytes,"resourceBytes":self.packet_resource_bytes}});
        if self.flat_plan_enabled {
            stats["flatPlanHits"] = self.flat_plan_hits.into();
        }
        stats
    }
    fn reuse(
        &mut self,
        key: &StaticRequest,
        request: &serde_json::Value,
    ) -> Result<Option<Vec<u8>>, String> {
        let Some(frame) = self.cached.as_ref().filter(|frame| &frame.key == key) else {
            return Ok(None);
        };
        let bytes = frame.emit(&acknowledged_ranges(&self.scope, Some(request))?)?;
        self.reuses += 1;
        Ok(Some(bytes))
    }
    pub(crate) fn bind(&mut self, scope: &str) {
        // Ordinary revisions keep immutable resource IDs. A freshly forked
        // engine starts empty and adopts the unique receipt nonce as its scope.
        let binding = serde_json::from_str::<serde_json::Value>(scope)
            .ok()
            .and_then(|v| {
                let values = [
                    "sessionGeneration",
                    "canvasOwner",
                    "documentIncarnation",
                    "lane",
                ]
                .iter()
                .map(|k| v.get(k).and_then(|v| v.as_str()).map(str::to_owned))
                .collect::<Option<Vec<_>>>()?;
                serde_json::to_string(&values).ok()
            })
            .unwrap_or_else(|| scope.to_owned());
        if self.scope.is_empty() || self.binding != binding {
            *self = Self {
                scope: scope.into(),
                binding,
                flat_plan_enabled: !scope.is_empty() && flat_scene_plan_enabled(),
                ..Self::default()
            }
        }
    }
    fn reuse_transfer(&mut self, key: &Key) -> Result<Option<(u32, Arc<[u8]>)>, String> {
        let Some(entry) = self.entries.get_mut(key) else {
            return Ok(None);
        };
        self.clock = self
            .clock
            .checked_add(1)
            .ok_or("Frame resource clock exhausted")?;
        self.ages.remove(&entry.age);
        entry.age = self.clock;
        self.ages.insert(self.clock, key.clone());
        Ok(Some((entry.id, key.data.clone())))
    }
    fn intern_curve(
        &mut self,
        words: &[f32],
        previous_id: Option<u32>,
    ) -> Result<(u32, Arc<[u8]>), String> {
        // The previous slot suggests an existing allocation. Match every
        // original f32 byte before reusing its immutable wire identity.
        #[cfg(target_endian = "little")]
        {
            let bytes: &[u8] = bytemuck::cast_slice(words);
            if let Some(key) = previous_id
                .and_then(|id| self.curve_transfer_keys.get(&id))
                .filter(|key| &*key.data == bytes)
                .cloned()
                && let Some(entry) = self.reuse_transfer(&key)?
            {
                return Ok(entry);
            }
            return self.intern_slice(4, bytes);
        }
        #[cfg(target_endian = "big")]
        {
            let _ = previous_id;
            let mut data = Vec::with_capacity(words.len() * 4);
            append_geometry(&mut data, words);
            self.intern(4, data)
        }
    }
    fn intern_slice(&mut self, kind: u8, data: &[u8]) -> Result<(u32, Arc<[u8]>), String> {
        // Unbound or oversized values cannot be cache hits or insertions.
        // They retain the original uncached path without scanning their bytes
        // solely to construct an index which will not be used.
        let digest = if !self.scope.is_empty() && data.len() <= self.limit().saturating_sub(256) {
            self.resource_hasher.hash_one((kind, data))
        } else {
            0
        };
        if let Some(entry) = self
            .entries
            .get_mut(&BorrowedKey { kind, digest, data } as &dyn KeyLookup)
        {
            self.clock = self
                .clock
                .checked_add(1)
                .ok_or("Frame resource clock exhausted")?;
            self.ages.remove(&entry.age);
            entry.age = self.clock;
            self.ages.insert(self.clock, entry.key.clone());
            return Ok((entry.id, entry.key.data.clone()));
        }
        self.intern_owned(kind, digest, Arc::from(data))
    }
    #[cfg_attr(not(test), allow(dead_code))]
    fn intern(&mut self, kind: u8, data: Vec<u8>) -> Result<(u32, Arc<[u8]>), String> {
        self.intern_slice(kind, &data)
    }
    fn intern_owned(
        &mut self,
        kind: u8,
        digest: u64,
        data: Arc<[u8]>,
    ) -> Result<(u32, Arc<[u8]>), String> {
        let key = Key {
            kind,
            digest,
            data: data.clone(),
        };
        self.clock = self
            .clock
            .checked_add(1)
            .ok_or("Frame resource clock exhausted")?;
        self.next = self
            .next
            .checked_add(1)
            .ok_or("Frame resource ID exhausted")?;
        let id = self.next;
        let bytes = data
            .len()
            .checked_add(256)
            .ok_or("Frame resource size overflow")?;
        let limit = self
            .limit()
            .saturating_sub(self.source_history_bytes)
            .saturating_sub(self.semantic_bytes)
            .saturating_sub(self.cached.as_ref().map_or(0, |frame| frame.charge));
        if !self.scope.is_empty() && bytes <= limit {
            while self.bytes + bytes > limit {
                let Some((_, old)) = self.ages.pop_first() else {
                    break;
                };
                self.evict_transfer(&old);
            }
            if kind == CURVE_RESOURCE {
                self.curve_transfer_keys.insert(id, key.clone());
            } else if kind == 2 {
                self.node_transfer_keys.insert(id, key.clone());
            }
            self.entries.insert(
                key.clone(),
                Entry {
                    id,
                    age: self.clock,
                    bytes,
                    key: key.clone(),
                },
            );
            self.ages.insert(self.clock, key);
            self.bytes += bytes;
        }
        Ok((id, data))
    }
    fn evict_transfer(&mut self, key: &Key) {
        if let Some(entry) = self.entries.remove(key) {
            self.bytes -= entry.bytes;
            if key.kind == CURVE_RESOURCE {
                self.curve_transfer_keys.remove(&entry.id);
            } else if key.kind == 2 {
                self.node_transfer_keys.remove(&entry.id);
            }
            if let Some(source) = self.image_transfer_sources.remove(&entry.id) {
                self.image_transfer_keys.remove(&source);
            }
        }
    }
    fn image_identity(&mut self, uri: &Arc<str>) -> Result<(u32, bool), String> {
        let address = Arc::as_ptr(uri) as *const u8 as usize;
        if let Some(id) = self.image_allocations.get(&address) {
            self.image_allocation_hits += 1;
            return Ok((*id, true));
        }
        if let Some(id) = self.image_semantics.get(uri) {
            return Ok((*id, true));
        }
        self.next_semantic = self
            .next_semantic
            .checked_add(1)
            .ok_or("Frame semantic ID exhausted")?;
        let id = self.next_semantic;
        let charge = uri.len().saturating_add(256);
        let limit = self
            .limit()
            .saturating_sub(self.source_history_bytes)
            .saturating_sub(self.cached.as_ref().map_or(0, |f| f.charge));
        if !self.scope.is_empty() && self.semantic_bytes.saturating_add(charge) <= limit {
            while self.bytes + self.semantic_bytes + charge > limit {
                let Some((_, old)) = self.ages.pop_first() else {
                    break;
                };
                self.evict_transfer(&old);
            }
            self.semantic_bytes += charge;
            self.image_semantics.insert(uri.clone(), id);
            self.image_allocations.insert(address, id);
            return Ok((id, true));
        }
        Ok((id, false))
    }
    fn intern_image(
        &mut self,
        source: u32,
        uri: &Arc<str>,
        retained: bool,
    ) -> Result<(u32, Arc<[u8]>), String> {
        if let Some(key) = self.image_transfer_keys.get(&source).cloned() {
            if let Some(entry) = self.entries.get_mut(&key) {
                self.clock = self
                    .clock
                    .checked_add(1)
                    .ok_or("Frame resource clock exhausted")?;
                let id = entry.id;
                let old = entry.age;
                entry.age = self.clock;
                self.ages.remove(&old);
                self.ages.insert(self.clock, key.clone());
                self.image_transfer_hits += 1;
                return Ok((id, key.data));
            }
            self.image_transfer_keys.remove(&source);
            self.image_transfer_sources
                .retain(|_, owner| *owner != source);
        }
        let result = self.intern_slice(1, uri.as_bytes())?;
        if retained {
            if let Some(key) = self.ages.get(&self.clock).cloned() {
                if self
                    .entries
                    .get(&key)
                    .is_some_and(|entry| entry.id == result.0)
                {
                    self.image_transfer_keys.insert(source, key);
                    self.image_transfer_sources.insert(result.0, source);
                }
            }
        }
        Ok(result)
    }
    /// Current immutable node semantics own their identity independently of
    /// transfer-cache LRU and relocatable program addresses. Exact bytes are
    /// retained under the SAME allowance, and a removed/oversized node never
    /// resurrects an identity from a digest alone.
    fn source_identity_slice(&mut self, name: &str, key: &[u8]) -> Result<u32, String> {
        if let Some(old) = self.semantics.get(name) {
            if old.key.as_slice() == key {
                self.semantic_hits += 1;
                return Ok(old.id);
            }
        }
        self.insert_source_identity(name, key.to_vec())
    }
    #[cfg_attr(not(test), allow(dead_code))]
    fn source_identity(&mut self, name: &str, key: Vec<u8>) -> Result<u32, String> {
        if let Some(old) = self.semantics.get(name) {
            if old.key == key {
                self.semantic_hits += 1;
                return Ok(old.id);
            }
        }
        self.insert_source_identity(name, key)
    }
    fn insert_source_identity(&mut self, name: &str, key: Vec<u8>) -> Result<u32, String> {
        if let Some(old) = self.semantics.remove(name) {
            self.semantic_bytes -= old.charge;
        }
        self.next_semantic = self
            .next_semantic
            .checked_add(1)
            .ok_or("Frame semantic ID exhausted")?;
        let id = self.next_semantic;
        let charge = key
            .capacity()
            .saturating_add(name.len())
            .saturating_add(256);
        let limit = self
            .limit()
            .saturating_sub(self.source_history_bytes)
            .saturating_sub(self.cached.as_ref().map_or(0, |f| f.charge));
        if !self.scope.is_empty() && self.semantic_bytes.saturating_add(charge) <= limit {
            while self.bytes + self.semantic_bytes + charge > limit {
                let Some((_, old)) = self.ages.pop_first() else {
                    break;
                };
                self.evict_transfer(&old);
            }
            self.semantic_bytes += charge;
            self.semantics.insert(
                name.to_owned(),
                SemanticEntry {
                    id,
                    key,
                    charge,
                    transfer_id: 0,
                },
            );
        }
        Ok(id)
    }
    fn encode(
        &mut self,
        scene: GpuScene,
        request: Option<&serde_json::Value>,
        revision: u64,
    ) -> Result<Vec<u8>, String> {
        self.encode_with_curves(scene, request, revision, &[], None)
    }
    fn encode_with_curves(
        &mut self,
        mut scene: GpuScene,
        request: Option<&serde_json::Value>,
        revision: u64,
        previous_curves: &[u32],
        previous_plan: Option<Box<FlatPlan>>,
    ) -> Result<Vec<u8>, String> {
        let shared = request.and_then(|r| r.get("prepareViewport")).is_some();
        let __t0 = std::time::Instant::now();
        // Borrow semantic fields; a large ACK must never be cloned only to be
        // removed from the frame key immediately afterwards.
        let frame_key = request
            .and_then(|r| r.as_object())
            .into_iter()
            .flat_map(|r| r.iter())
            .filter(|(key, _)| {
                key.as_str() != "frameResources"
                    && (!shared || !["gpuViewport", "width", "height"].contains(&key.as_str()))
            })
            .collect::<BTreeMap<_, _>>();
        let frame_key = serde_json::to_string(&(revision, frame_key)).map_err(|e| e.to_string())?;
        if self.frame_key.as_ref() != Some(&frame_key) {
            self.frame = self
                .frame
                .checked_add(1)
                .ok_or("Frame sequence exhausted")?;
            self.frame_key = Some(frame_key);
        }
        let ranges = acknowledged_ranges(&self.scope, request)?;
        let mut cache_key = self.pending_request.take();
        let cache_limit = self.limit();
        let flat_plan = self.flat_plan_enabled && cache_key.is_some();
        let mut resources = Vec::new();
        let mut resource_charge = 0usize;
        let mut pending_resources = Vec::new();
        let mut payload_len = 0usize;
        let mut included = HashSet::new();
        let mut record = |id: u32, kind: u8, data: &Arc<[u8]>| -> Result<(), String> {
            if !included.insert(id) {
                return Ok(());
            }
            if cache_key.is_some() {
                resource_charge = resource_charge
                    .saturating_add(data.len())
                    .saturating_add(256);
                if resource_charge <= cache_limit {
                    resources.push((id, kind, data.clone()))
                } else {
                    resources.clear();
                    cache_key = None;
                }
            }
            if known(&ranges, id) {
                return Ok(());
            }
            payload_len = payload_len
                .checked_add(9)
                .and_then(|n| n.checked_add(data.len()))
                .ok_or("GPU frame too large")?;
            pending_resources.push((id, kind, Arc::clone(data)));
            Ok(())
        };
        self.semantics.retain(|name, entry| {
            if scene.nodes.contains_key(name) {
                true
            } else {
                self.semantic_bytes -= entry.charge;
                false
            }
        });
        let __p0 = std::time::Instant::now();
        let plan = PacketPlan::prepare(&scene, flat_plan, previous_plan);
        PROFILE[9].fetch_add(__p0.elapsed().as_nanos() as u64, std::sync::atomic::Ordering::Relaxed);
        let curve_spans = if !self.scope.is_empty() && curve_resources_requested(request) {
            curve_partition(&scene)
        } else {
            None
        };
        // Scene drop would see empty buffers after these takes. Recycle the
        // allocations the encoder still owns, including when encoding fails.
        let vertices = super::scratch::RecycledF32::vertices(std::mem::take(&mut scene.vertices));
        let curves = super::scratch::RecycledF32::curves(std::mem::take(&mut scene.curves));
        self.curve_word_bytes = curves.len().saturating_mul(4);
        let mut nodes = std::mem::take(&mut scene.nodes);
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct CurveResources {
            words: usize,
            ids: Vec<u32>,
        }
        let mut curve_ids = HashMap::new();
        let curve_resources = if let Some(spans) = curve_spans {
            let mut ids = Vec::with_capacity(spans.len());
            for (slot, (first, count)) in spans.into_iter().enumerate() {
                crate::render_cancellation::checkpoint()?;
                let (id, data) = self.intern_curve(
                    &curves[first..first + count],
                    previous_curves.get(slot).copied(),
                )?;
                record(id, CURVE_RESOURCE, &data)?;
                ids.push(id);
                curve_ids.insert((first, count), id);
            }
            Some(CurveResources {
                words: curves.len(),
                ids,
            })
        } else {
            None
        };
        // Encoded replies own their bytes. The producer only needs to retain
        // programs from the current pose for a later acknowledgement. An inline
        // release does not register blocks and must not drop programs the next
        // drag can still reuse.
        if let Some(ref cr) = curve_resources {
            self.last_curve_ids = cr.ids.clone();
            let active_curves: HashSet<_> = curve_ids.values().copied().collect();
            let obsolete: Vec<_> = self
                .curve_transfer_keys
                .iter()
                .filter(|(id, _)| !active_curves.contains(id))
                .map(|(_, key)| key.clone())
                .collect();
            for key in obsolete {
                if let Some(entry) = self.entries.get(&key) {
                    self.ages.remove(&entry.age);
                }
                self.evict_transfer(&key);
            }
        }
        // Admitted image identities already own and compare the complete URI.
        // Only an over-budget image needs a second, packet-local content table.
        let mut unretained_images = HashMap::<Arc<str>, (u32, u32)>::new();
        let mut image_addresses = HashMap::<usize, (u32, u32)>::new();
        let mut image_transports = HashMap::<u32, u32>::new();
        // A container's identity includes every compiled child, including
        // empty/cull transitions. Its own paint/program equality alone cannot
        // certify a retained subtree after a descendant edit.
        let order = plan.source_order()?;
        PROFILE[0].fetch_add(__t0.elapsed().as_nanos() as u64, std::sync::atomic::Ordering::Relaxed);
        let __t1 = std::time::Instant::now();
        let mut node_resources: Vec<(&str, u32)> = Vec::with_capacity(order.len());
        let mut source_ids = HashMap::<&str, u32>::with_capacity(order.len());
        let mut wire = frame_wire::Batch::new();
        let share_children = !self.scope.is_empty() && child_lists_requested(request);
        let compiled_count = nodes.len();
        let mut source_key = Vec::with_capacity(1024);
        let mut transport_images = Vec::<u32>::new();
        for name in order {
            let node = nodes
                .get_mut(name)
                .ok_or_else(|| format!("Compiled scene plan references missing node {name}"))?;
            crate::render_cancellation::checkpoint()?;
            transport_images.clear();
            let mut mismatched_image = false;
            // Exact image identity retains each original URI once. Repeated
            // paints never embed another large URI in their semantic proof.
            {
                let mut image = |paint: &mut Paint| -> Result<(), String> {
                    if let Some(uri) = paint.image.take() {
                        let address = Arc::as_ptr(&uri) as *const u8 as usize;
                        let local = || {
                            if unretained_images.is_empty() {
                                None
                            } else {
                                unretained_images.get(&uri)
                            }
                        };
                        let (source, id) =
                            if let Some(ids) = image_addresses.get(&address).or_else(local) {
                                *ids
                            } else {
                                let (source, retained) = self.image_identity(&uri)?;
                                let id = if let Some(id) = image_transports.get(&source) {
                                    *id
                                } else {
                                    let (id, data) = self.intern_image(source, &uri, retained)?;
                                    record(id, 1, &data)?;
                                    image_transports.insert(source, id);
                                    id
                                };
                                // Never memoize a bare address for an equal but
                                // separately allocated URI: its last owner can
                                // disappear when this paint is replaced below.
                                if !retained {
                                    unretained_images.insert(uri, (source, id));
                                    image_addresses.insert(address, (source, id));
                                } else if self.image_allocations.contains_key(&address) {
                                    image_addresses.insert(address, (source, id));
                                }
                                (source, id)
                            };
                        if source != id {
                            mismatched_image = true;
                        }
                        transport_images.push(id);
                        paint.image = Some(source.to_string().into());
                    }
                    Ok(())
                };
                for p in &mut node.fills {
                    image(&mut p.paint)?
                }
                for s in &mut node.strokes {
                    image(&mut s.paint.paint)?
                }
                if let Some(replay) = &mut node.texture_replay {
                    image(&mut replay.paint)?
                }
            }
            source_key.clear();
            let __n0 = std::time::Instant::now();
            if mismatched_image {
                wire.append_node_source(node, &mut source_key)?;
                let mut idx = 0usize;
                let mut transport = |paint: &mut Paint| {
                    if paint.image.is_some() {
                        paint.image = Some(transport_images[idx].to_string().into());
                        idx += 1;
                    }
                };
                for p in &mut node.fills {
                    transport(&mut p.paint)
                }
                for s in &mut node.strokes {
                    transport(&mut s.paint.paint)
                }
                if let Some(replay) = &mut node.texture_replay {
                    transport(&mut replay.paint)
                }
                wire.begin_node_resource(node, false)?;
            } else if let Some((encoded_node, first_offsets)) =
                wire.begin_node_resource(node, true)?
            {
                let len =
                    u32::try_from(encoded_node.len()).map_err(|_| "Source identity too large")?;
                source_key.reserve(4 + encoded_node.len() + 64);
                source_key.extend_from_slice(&len.to_le_bytes());
                source_key.extend_from_slice(encoded_node);
                for &offset in first_offsets {
                    source_key[4 + offset..4 + offset + 8].fill(0);
                }
            } else {
                wire.append_node_source(node, &mut source_key)?;
                wire.begin_node_resource(node, false)?;
            }
            PROFILE[7].fetch_add(__n0.elapsed().as_nanos() as u64, std::sync::atomic::Ordering::Relaxed);
            let __n0b = std::time::Instant::now();
            for path in path_meshes(node) {
                let (data, first, count) = if let Some(area) = &path.area {
                    (&curves, area.first as usize * 4, area.count as usize * 4)
                } else if let Some(analytic) = &path.analytic {
                    (
                        &curves,
                        analytic.first as usize * 4,
                        analytic.count as usize * 16,
                    )
                } else {
                    (&vertices, path.first as usize * 2, path.count as usize * 2)
                };
                let values = data
                    .get(first..first.checked_add(count).ok_or("Invalid program span")?)
                    .ok_or("Invalid program span")?;
                source_key.extend(
                    u32::try_from(count)
                        .map_err(|_| "Invalid program span")?
                        .to_le_bytes(),
                );
                let retained_id = curve_span(path).and_then(|span| curve_ids.get(&span).copied());
                if let Some(id) = retained_id {
                    // IDs are scope-local and intern against every original
                    // word. An eviction assigns a fresh ID, never a false hit.
                    source_key.push(1);
                    source_key.extend(id.to_le_bytes());
                } else {
                    source_key.push(0);
                    append_geometry(&mut source_key, values);
                }
            }
            if node.children.is_empty() {
                source_key.extend_from_slice(&[7, 0]);
            } else {
                wire.append_aux(
                    &ChildrenSource(&node.children, &source_ids),
                    &mut source_key,
                )?;
            }
            let source_id = self.source_identity_slice(name, &source_key)?;
            PROFILE[8].fetch_add(__n0b.elapsed().as_nanos() as u64, std::sync::atomic::Ordering::Relaxed);
            let __n1 = std::time::Instant::now();
            source_ids.insert(name.as_str(), source_id);
            // A sparse tile still needs the authored sequence and every gap
            // for masks, solid runs, focus prefixes and offscreen parent lookups.
            // Intern it separately from the viewport-dependent node rectangle.
            // Its full contents already participated in the source key above.
            if share_children
                && node.children.len() >= 1024
                && node.children.len() / 8 >= compiled_count
            {
                let children = std::mem::take(&mut node.children);
                let (child_id, data) =
                    self.intern_slice(CHILD_LIST_RESOURCE, wire.encode_slice(&children)?)?;
                record(child_id, CHILD_LIST_RESOURCE, &data)?;
                wire.begin_node_resource(&*node, false)?;
                wire.child_list_reference(child_id)?;
                node.children = children;
            }
            let finished = wire.finish_node_resource(source_id)?;
            let prev_tid = self.semantics.get(name).map_or(0, |s| s.transfer_id);
            let (id, data) = if prev_tid != 0
                && let Some(key) = self
                    .node_transfer_keys
                    .get(&prev_tid)
                    .filter(|k| &*k.data == finished)
                    .cloned()
                && let Some(entry) = self.reuse_transfer(&key)?
            {
                entry
            } else {
                let entry = self.intern_slice(2, finished)?;
                if let Some(sem) = self.semantics.get_mut(name) {
                    sem.transfer_id = entry.0;
                }
                entry
            };
            record(id, 2, &data)?;
            node_resources.push((name.as_str(), id));
            PROFILE[6].fetch_add(__n1.elapsed().as_nanos() as u64, std::sync::atomic::Ordering::Relaxed);
        }
        self.image_semantics.retain(|uri, source| {
            if image_transports.contains_key(source) {
                true
            } else {
                self.semantic_bytes -= uri.len() + 256;
                self.image_allocations
                    .remove(&(Arc::as_ptr(uri) as *const u8 as usize));
                if let Some(key) = self.image_transfer_keys.remove(source) {
                    if let Some(entry) = self.entries.get(&key) {
                        self.image_transfer_sources.remove(&entry.id);
                    }
                }
                false
            }
        });
        node_resources.sort_by(|a, b| a.0.cmp(&b.0));
        PROFILE[1].fetch_add(__t1.elapsed().as_nanos() as u64, std::sync::atomic::Ordering::Relaxed);
        let __t2 = std::time::Instant::now();
        let compiled_nodes = node_resources.len();
        // Keep the transfer ID and acknowledgement semantics of the general
        // path even when the topology proof lets us reuse the encoded bytes.
        let encoded_plan = match &plan {
            PacketPlan::Flat(plan) => wire.encode_slice(plan)?,
            PacketPlan::Shared(plan) => wire.encode_slice(plan.as_ref())?,
            PacketPlan::Reused(plan) => plan.bytes.as_ref(),
        };
        let (plan_id, plan_bytes) = self.intern_slice(3, encoded_plan)?;
        record(plan_id, 3, &plan_bytes)?;
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Metadata<'a> {
            #[serde(flatten)]
            scene: &'a GpuScene,
            resource_scope: &'a str,
            frame_sequence: frame_wire::FrameSequence,
            node_resources: Vec<(&'a str, u32)>,
            scene_plan: u32,
            #[serde(skip_serializing_if = "Option::is_none")]
            curve_resources: Option<&'a CurveResources>,
        }
        let (metadata, sequence_offset) = frame_wire::encode_frame(
            &Metadata {
                scene: &scene,
                resource_scope: &self.scope,
                frame_sequence: frame_wire::FrameSequence(self.frame),
                node_resources,
                scene_plan: plan_id,
                curve_resources: curve_resources.as_ref(),
            },
            compiled_nodes + 32,
        )?;
        let start = 24usize
            .checked_add(metadata.len())
            .and_then(|n| n.checked_add(3))
            .map(|n| n & !3)
            .ok_or("GPU frame too large")?;
        let inline_curves = if curve_resources.is_some() {
            &[][..]
        } else {
            curves.as_slice()
        };
        let total = vertices
            .len()
            .checked_add(inline_curves.len())
            .and_then(|n| n.checked_mul(4))
            .and_then(|n| n.checked_add(start))
            .and_then(|n| n.checked_add(payload_len))
            .ok_or("GPU frame too large")?;
        let mut bytes = Vec::with_capacity(total);
        bytes.extend(b"FGSC");
        for value in [
            1,
            metadata.len(),
            vertices.len(),
            inline_curves.len(),
            payload_len,
        ] {
            bytes.extend(
                u32::try_from(value)
                    .map_err(|_| "GPU frame too large")?
                    .to_le_bytes(),
            );
        }
        bytes.extend(metadata);
        bytes.resize(start, 0);
        append_geometry(&mut bytes, &vertices);
        append_geometry(&mut bytes, inline_curves);
        let prefix_len = bytes.len();
        PROFILE[2].fetch_add(__t2.elapsed().as_nanos() as u64, std::sync::atomic::Ordering::Relaxed);
        let __t3 = std::time::Instant::now();
        for (id, kind, data) in pending_resources {
            crate::render_cancellation::checkpoint()?;
            append_resource(&mut bytes, id, kind, &data)?;
        }
        crate::render_cancellation::checkpoint()?;
        PROFILE[3].fetch_add(__t3.elapsed().as_nanos() as u64, std::sync::atomic::Ordering::Relaxed);
        let __t4 = std::time::Instant::now();
        if matches!(plan, PacketPlan::Reused(_)) {
            self.flat_plan_hits = self.flat_plan_hits.saturating_add(1);
        }
        if let Some(key) = cache_key {
            let charge = resource_charge
                .saturating_add(prefix_len)
                .saturating_add(key.1.capacity())
                .saturating_add(256);
            if charge.saturating_add(self.semantic_bytes) <= cache_limit {
                while self
                    .source_history_bytes
                    .saturating_add(self.semantic_bytes)
                    .saturating_add(charge)
                    > cache_limit
                    && !self.source_history.is_empty()
                {
                    self.evict_source_frame();
                }
                while self.bytes + self.semantic_bytes + self.source_history_bytes + charge
                    > cache_limit
                {
                    let Some((_, old)) = self.ages.pop_first() else {
                        break;
                    };
                    self.evict_transfer(&old);
                }
                // Admit the ordinary cached packet first. The proof can
                // use spare space, so it never causes transfer/history evictions.
                let room = cache_limit.saturating_sub(
                    self.bytes
                        .saturating_add(self.semantic_bytes)
                        .saturating_add(self.source_history_bytes)
                        .saturating_add(charge),
                );
                let flat_plan = match plan {
                    PacketPlan::Reused(mut plan) => {
                        plan.bytes = plan_bytes;
                        Some(plan)
                    }
                    PacketPlan::Flat(plan) => Some(Box::new(FlatPlan::new(
                        plan.roots,
                        plan.source_order?,
                        plan_bytes,
                    ))),
                    PacketPlan::Shared(_) => None,
                }
                .filter(|plan| plan.charge <= room);
                let charge = charge + flat_plan.as_ref().map_or(0, |plan| plan.charge);
                let mut prefix = bytes[..prefix_len].to_vec();
                prefix[20..24].fill(0);
                let (mut min_id, mut max_id) = (u32::MAX, 0);
                let mut resource_wire_bytes = 0;
                for (id, _, data) in &resources {
                    min_id = min_id.min(*id);
                    max_id = max_id.max(*id);
                    resource_wire_bytes += 9 + data.len();
                }
                let resource_bounds = (!resources.is_empty()).then_some((min_id, max_id));
                self.cached = Some(EncodedFrame {
                    flat_plan,
                    key,
                    prefix,
                    resources,
                    resource_bounds,
                    resource_wire_bytes,
                    charge,
                    sequence_offset: 24 + sequence_offset,
                    sequence: self.frame,
                    nodes: compiled_nodes,
                    authored_nodes: 0,
                    resolved_nodes: 0,
                });
            }
        }
        PROFILE[4].fetch_add(__t4.elapsed().as_nanos() as u64, std::sync::atomic::Ordering::Relaxed);
        Ok(bytes)
    }
}
static PROFILE: [std::sync::atomic::AtomicU64; 10] = [
    std::sync::atomic::AtomicU64::new(0),
    std::sync::atomic::AtomicU64::new(0),
    std::sync::atomic::AtomicU64::new(0),
    std::sync::atomic::AtomicU64::new(0),
    std::sync::atomic::AtomicU64::new(0),
    std::sync::atomic::AtomicU64::new(0),
    std::sync::atomic::AtomicU64::new(0),
    std::sync::atomic::AtomicU64::new(0),
    std::sync::atomic::AtomicU64::new(0),
    std::sync::atomic::AtomicU64::new(0),
];
impl GpuScene {
    pub fn into_packet(self) -> Result<Vec<u8>, String> {
        FrameSceneContext::default().encode(self, None, 0)
    }
}
impl crate::Engine {
    pub(crate) fn invalidate_frame_scene_request(&mut self) {
        self.frame_scene.cached = None;
        self.frame_scene.pending_request = None;
        self.frame_scene.frame_key = None;
    }
    pub fn bind_frame_scene_scope(&mut self, scope: &str) -> Result<(), String> {
        if scope.len() > 4096 {
            return Err("Frame scope too large".into());
        }
        self.frame_scene.bind(scope);
        self.reserve_render_cache_bytes();
        Ok(())
    }
    pub fn compile_gpu_packet_request(&mut self, options: &str) -> Result<Vec<u8>, String> {
        self.compile_gpu_packet_request_checked(options, |_| Ok(()))
    }
    fn deliver_scene_packet(
        &mut self,
        fields: &serde_json::Value,
        raw: Vec<u8>,
        compile_ms: f64,
        encode_ms: f64,
    ) -> Result<Vec<u8>, String> {
        let pack_started = packet_clock();
        let raw = if curve_u16_requested(Some(fields)) {
            repack_scene_curves(raw)?
        } else {
            raw
        };
        let scene_bytes = raw.len() as u64;
        let info = inspect_fgsc(&raw);
        let bytes = if scene_lz4_requested(Some(fields)) {
            compress_scene_packet(raw)?
        } else {
            raw
        };
        let encode_ms = encode_ms + packet_millis(pack_started);
        let info = info.unwrap_or(FgscInfo {
            geometry_bytes: 0,
            inline_curve_bytes: 0,
            inline_curve_wire_bytes: 0,
            curve_sent_bytes: 0,
            curve_logical_bytes: 0,
            node_sent_bytes: 0,
            image_sent_bytes: 0,
            plan_sent_bytes: 0,
        });
        let logical = if self.frame_scene.curve_word_bytes == 0 {
            info.inline_curve_bytes
        } else {
            self.frame_scene.curve_word_bytes
        };
        let vertex = info.geometry_bytes.saturating_sub(info.inline_curve_bytes);
        self.frame_scene.packet_compile_ms = compile_ms;
        self.frame_scene.packet_encode_ms = encode_ms;
        self.frame_scene.packet_scene_bytes = scene_bytes;
        self.frame_scene.packet_wire_bytes = bytes.len() as u64;
        self.frame_scene.packet_geometry_bytes = vertex.saturating_add(logical) as u64;
        self.frame_scene.packet_wire_geometry_bytes = vertex
            .saturating_add(info.inline_curve_wire_bytes)
            .saturating_add(info.curve_sent_bytes)
            as u64;
        self.frame_scene.packet_inline_curve_bytes = info.inline_curve_bytes as u64;
        self.frame_scene.packet_curve_sent_bytes = info.curve_sent_bytes as u64;
        self.frame_scene.packet_curve_omitted_bytes = logical
            .saturating_sub(info.inline_curve_bytes)
            .saturating_sub(info.curve_logical_bytes)
            as u64;
        // Split what this pose actually generated from what crossed the
        // boundary: the vertex arena is always inline, curves and node wire
        // bodies move as resources the receiver may already acknowledge.
        self.frame_scene.packet_vertex_bytes =
            info.geometry_bytes.saturating_sub(info.inline_curve_bytes) as u64;
        self.frame_scene.packet_node_resource_bytes = info.node_sent_bytes as u64;
        self.frame_scene.packet_image_resource_bytes = info.image_sent_bytes as u64;
        self.frame_scene.packet_plan_resource_bytes = info.plan_sent_bytes as u64;
        self.frame_scene.packet_resource_bytes =
            info.curve_sent_bytes
                .saturating_add(info.node_sent_bytes)
                .saturating_add(info.image_sent_bytes)
                .saturating_add(info.plan_sent_bytes) as u64;
        Ok(bytes)
    }
    pub(crate) fn compile_gpu_packet_request_checked(
        &mut self,
        options: &str,
        mut accept: impl FnMut(&GpuScene) -> Result<(), String>,
    ) -> Result<Vec<u8>, String> {
        crate::render_cancellation::checkpoint()?;
        let fields: serde_json::Value = serde_json::from_str(options).map_err(|e| e.to_string())?;
        let object = fields
            .as_object()
            .ok_or("Render options must be an object")?;
        let semantic = object
            .iter()
            .filter(|(key, _)| key.as_str() != "frameResources")
            .collect::<BTreeMap<_, _>>();
        if fields.get("gpuPoseLeaf").is_some() {
            let compiler_fields = serde_json::Value::Object(
                semantic
                    .into_iter()
                    .filter(|(k, _)| k.as_str() != "gpuDensePaint")
                    .map(|(key, value)| (key.clone(), value.clone()))
                    .collect(),
            );
            let compile_started = packet_clock();
            let mut scene = self.compile_gpu_request_value(compiler_fields)?;
            accept(&scene)?;
            let compile_ms = packet_millis(compile_started);
            let encode_started = packet_clock();
            let omit_images = fields
                .get("frameResources")
                .and_then(|v| v.get("omitImages"))
                .and_then(serde_json::Value::as_bool)
                == Some(true);
            if omit_images {
                let sentinel: Arc<str> = Arc::from("__pose_leaf_img__");
                for node in scene.nodes.values_mut() {
                    for fill in &mut node.fills {
                        if fill.paint.image.is_some() {
                            fill.paint.image = Some(sentinel.clone());
                        }
                    }
                    for stroke in &mut node.strokes {
                        if stroke.paint.paint.image.is_some() {
                            stroke.paint.paint.image = Some(sentinel.clone());
                        }
                    }
                }
            }
            let raw = scene.into_packet()?;
            return self.deliver_scene_packet(
                &fields,
                raw,
                compile_ms,
                packet_millis(encode_started),
            );
        }
        let clipped_pose_transport = !self.frame_scene.scope.is_empty()
            && fields.get("captureViewport").is_some()
            && fields
                .get("rasterProfile")
                .and_then(serde_json::Value::as_str)
                == Some("analytic")
            && fields
                .get("frameResources")
                .and_then(|value| value.get("clippedPoseTransport"))
                .and_then(serde_json::Value::as_bool)
                == Some(true);
        // Release can cancel a superseded packet for the same clipped lane.
        // Keep its established index eligibility until the lane's contract
        // changes, so that cancellation cannot force a whole-page rebuild.
        self.frame_scene.clipped_pose_transport &= clipped_pose_transport;
        let request_key = if !self.frame_scene.scope.is_empty()
            && fields
                .get("animation")
                .is_none_or(serde_json::Value::is_null)
        {
            let key = packet_request_key(&semantic, &fields)?;
            (key.len() <= 65536).then_some(key)
        } else {
            None
        };
        if let (Some(revision), Some(key)) = (self.static_scene_revision(), request_key.as_ref()) {
            if let Some(bytes) = self.frame_scene.reuse(&(revision, key.clone()), &fields)? {
                self.frame_scene.clipped_pose_transport = clipped_pose_transport;
                return self.deliver_scene_packet(&fields, bytes, 0., 0.);
            }
        }
        // Only the most recent successful exact request can short-circuit.
        // A different camera, invalidation or failure cannot revive an old
        // frame sequence, and no ACK dictionary participates in compilation.
        let previous = self.frame_scene.cached.take();
        let previous_curves: Vec<_> = if curve_resources_requested(Some(&fields)) {
            if let Some(frame) = &previous {
                frame
                    .resources
                    .iter()
                    .take_while(|(_, kind, _)| *kind == 4)
                    .map(|(id, _, _)| *id)
                    .collect()
            } else {
                self.frame_scene.last_curve_ids.clone()
            }
        } else {
            Vec::new()
        };
        let previous_plan = previous.and_then(|frame| frame.flat_plan);
        self.frame_scene.compilations += 1;
        let dense = match fields.get("gpuDensePaint") {
            None => false,
            Some(serde_json::Value::Bool(value)) => *value,
            _ => return Err("Invalid dense source paint option".into()),
        };
        let compiler_fields = serde_json::Value::Object(
            semantic
                .into_iter()
                .filter(|(k, _)| k.as_str() != "gpuDensePaint")
                .map(|(key, value)| (key.clone(), value.clone()))
                .collect(),
        );
        let compile_started = packet_clock();
        let mut scene = self.compile_gpu_request_value(compiler_fields)?;
        accept(&scene)?;
        if dense
            && scene
                .color_management
                .is_some_and(|s| s.document_space == crate::color::ColorSpace::Srgb)
            && scene.resolve.is_none()
            && scene.presentation.is_none()
        {
            super::dense_coverage::pack(&mut scene)?;
            super::dense_paint::compile(&mut scene)?;
        }
        let compile_ms = packet_millis(compile_started);
        let encode_started = packet_clock();
        if self.frame_scene.scope.is_empty() {
            let raw = scene.into_packet()?;
            return self.deliver_scene_packet(
                &fields,
                raw,
                compile_ms,
                packet_millis(encode_started),
            );
        }
        self.frame_scene.pending_request = request_key
            .and_then(|key| self.static_scene_revision().map(|revision| (revision, key)));
        let encoded = self.frame_scene.encode_with_curves(
            scene,
            Some(&fields),
            self.geo_revision,
            &previous_curves,
            previous_plan,
        );
        if encoded.is_ok() {
            self.frame_scene.clipped_pose_transport = clipped_pose_transport;
        }
        self.reserve_render_cache_bytes();
        let raw = encoded?;
        self.deliver_scene_packet(&fields, raw, compile_ms, packet_millis(encode_started))
    }
}

/// Lossless LZ4 envelope for a multi-megabyte FGSC that would otherwise be
/// copied through the preparation host. The inflated bytes are the original
/// packet. Anything under 1 MiB, already wrapped, or not smaller after LZ4
/// is returned unchanged.
pub fn compact_large_scene_packet(packet: Vec<u8>) -> Result<Vec<u8>, String> {
    const MIN_BYTES: usize = 1024 * 1024;
    if packet.len() < MIN_BYTES || !packet.starts_with(b"FGSC") {
        return Ok(packet);
    }
    compress_scene_packet(packet)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn fixture() -> (crate::Engine, String) {
        let mut engine = crate::Engine::new();
        engine.load_document(&json!({"schemaVersion":1,"id":"d","name":"d","pages":[{"id":"p","name":"p","background":"#ffffff","children":["r"]}],
            "nodes":{"r":{"id":"r","kind":"ellipse","width":30,"height":20,"fills":[{"kind":"solid","color":"#123456"}]}}}).to_string()).unwrap();
        let options=json!({"pageId":"p","width":64,"height":64,"view":{"x":0.125,"y":0.375,"zoom":1.3},"rasterProfile":"figmaSubpixel"}).to_string();
        (engine, options)
    }
    #[test]
    fn flat_plan_matches_the_general_planner_with_numeric_ids_and_culled_roots() {
        let (mut engine, request) = fixture();
        let mut scene = engine.compile_gpu_request(&request).unwrap();
        let leaf = scene.nodes.remove("r").unwrap();
        let ids = ["2", "10", "01", "4294967294", "4294967295", "z"];
        scene.nodes = ids
            .into_iter()
            .map(|id| (id.into(), leaf.clone()))
            .collect();
        scene.roots = [
            "z",
            "10",
            "01",
            "4294967294",
            "2",
            "culled",
            "4294967295",
            "2",
        ]
        .into_iter()
        .map(str::to_owned)
        .collect();
        let compare = |scene: &GpuScene| {
            let (flat, same) = FlatScene::classify(scene, None).unwrap();
            assert!(!same);
            let fast = flat.plan();
            assert_eq!(fast, scene.scene_plan());
            assert_eq!(
                frame_wire::encode(&fast),
                frame_wire::encode(&scene.scene_plan())
            );
            fast.source_order.unwrap()
        };
        let order = compare(&scene);
        assert!(FlatScene::classify(&scene, Some(&order)).unwrap().1);
        scene.nodes.remove("01");
        assert!(!FlatScene::classify(&scene, Some(&order)).unwrap().1);
        compare(&scene);
        scene.roots.reverse();
        let bytes = Arc::from(frame_wire::encode(&scene.scene_plan()).unwrap());
        let witness = FlatPlan::new(
            scene.roots.iter().cloned().rev().collect(),
            compare(&scene),
            bytes,
        );
        assert!(matches!(
            PacketPlan::prepare(&scene, true, Some(Box::new(witness))),
            PacketPlan::Flat(_),
        ));

        let node = scene.nodes.get_mut("z").unwrap();
        node.children.push("culled".into());
        assert!(FlatScene::classify(&scene, None).is_none());
        let node = scene.nodes.get_mut("z").unwrap();
        node.children.clear();
        node.mask = true;
        assert!(FlatScene::classify(&scene, None).is_none());
        let node = scene.nodes.get_mut("z").unwrap();
        node.mask = false;
        node.clip = true;
        assert!(FlatScene::classify(&scene, None).is_none());
        let node = scene.nodes.get_mut("z").unwrap();
        node.clip = false;
        node.fills[0].paint.image = Some("image".into());
        assert!(FlatScene::classify(&scene, None).is_none());
    }

    #[test]
    fn flat_plan_preserves_cold_warm_and_fresh_receiver_packets() {
        use crate::math::Transform;
        let (mut baseline, request) = fixture();
        let (mut candidate, _) = fixture();
        let mut options: serde_json::Value = serde_json::from_str(&request).unwrap();
        for frame in 0..6 {
            if frame == 0 || frame == 4 {
                let scope = if frame == 0 { "owner-a" } else { "owner-b" };
                baseline.bind_frame_scene_scope(scope).unwrap();
                candidate.bind_frame_scene_scope(scope).unwrap();
                baseline.frame_scene.flat_plan_enabled = false;
                candidate.frame_scene.flat_plan_enabled = true;
                assert!(candidate.frame_scene.cached.is_none());
            }
            if frame > 0 {
                for engine in [&mut baseline, &mut candidate] {
                    let transform = Transform([1., 0., 0., 1., frame as f64 * 0.37, 0.]);
                    assert!(
                        engine
                            .apply_interaction_transforms(&[("r".to_owned(), transform)].into(),)
                            .unwrap()
                    );
                }
            }
            let request = options.to_string();
            let expected = baseline.compile_gpu_packet_request(&request).unwrap();
            let actual = candidate.compile_gpu_packet_request(&request).unwrap();
            assert_eq!(actual, expected);
            assert_eq!(
                candidate.frame_scene.flat_plan_hits,
                if frame < 4 {
                    frame as u64
                } else {
                    (frame - 4) as u64
                },
            );
            assert!(
                baseline
                    .frame_scene
                    .cached
                    .as_ref()
                    .unwrap()
                    .flat_plan
                    .is_none()
            );
            assert!(
                candidate
                    .frame_scene
                    .cached
                    .as_ref()
                    .unwrap()
                    .flat_plan
                    .is_some()
            );
            if frame == 0 {
                // Acknowledging the old owner must have no effect after rebinding.
                options["frameResources"] =
                    json!({"scope":"owner-a","ranges":[[1,candidate.frame_scene.next]]});
            }
        }
    }

    #[test]
    fn flat_plan_uses_only_spare_retention_and_leaves_source_replay_uncharged() {
        let (mut baseline, request) = fixture();
        let (mut candidate, _) = fixture();
        for engine in [&mut baseline, &mut candidate] {
            engine.bind_frame_scene_scope("memory-control").unwrap();
            engine.frame_scene.limit_override = Some(1024 * 1024);
        }
        baseline.frame_scene.flat_plan_enabled = false;
        candidate.frame_scene.flat_plan_enabled = true;
        let expected = baseline.compile_gpu_packet_request(&request).unwrap();
        assert_eq!(
            candidate.compile_gpu_packet_request(&request).unwrap(),
            expected
        );
        let normal_bytes = baseline.frame_scene.bytes();
        assert!(candidate.frame_scene.bytes() > normal_bytes);

        candidate.frame_scene.limit_retention(Some(normal_bytes));
        let cached = candidate.frame_scene.cached.as_ref().unwrap();
        assert!(cached.flat_plan.is_none());
        assert_eq!(candidate.frame_scene.bytes(), normal_bytes);
        assert_eq!(
            candidate.compile_gpu_packet_request(&request).unwrap(),
            expected
        );

        candidate.bind_frame_scene_scope("history-control").unwrap();
        baseline.bind_frame_scene_scope("history-control").unwrap();
        candidate.frame_scene.flat_plan_enabled = true;
        baseline.frame_scene.flat_plan_enabled = false;
        assert_eq!(
            candidate.compile_gpu_packet_request(&request).unwrap(),
            baseline.compile_gpu_packet_request(&request).unwrap(),
        );
        for engine in [&mut baseline, &mut candidate] {
            let revision = engine.frame_scene.cached.as_ref().unwrap().key.0;
            engine.frame_scene.retain_source(revision, 1, 1);
            assert!(
                engine
                    .frame_scene
                    .source_history
                    .front()
                    .unwrap()
                    .flat_plan
                    .is_none()
            );
        }
        assert_eq!(candidate.frame_scene.bytes(), baseline.frame_scene.bytes());
    }

    #[test]
    fn sparse_child_lists_require_negotiation_and_survive_a_viewport_change() {
        fn tables(packet: &[u8]) -> Vec<(u32, &[u8])> {
            let mut at =
                packet.len() - u32::from_le_bytes(packet[20..24].try_into().unwrap()) as usize;
            let mut found = Vec::new();
            while at < packet.len() {
                let id = u32::from_le_bytes(packet[at..at + 4].try_into().unwrap());
                let size = u32::from_le_bytes(packet[at + 5..at + 9].try_into().unwrap()) as usize;
                if packet[at + 4] == CHILD_LIST_RESOURCE {
                    found.push((id, &packet[at + 9..at + 9 + size]));
                }
                at += 9 + size;
            }
            found
        }
        let (mut engine, options) = fixture();
        let ids = (0..1100)
            .map(|i| format!("offscreen-{i}"))
            .collect::<Vec<_>>();
        let make = |engine: &mut crate::Engine, x: i32| {
            let mut scene = engine.compile_gpu_request(&options).unwrap();
            let root = scene.nodes.get_mut("r").unwrap();
            root.children = ids.clone();
            root.rect.x += x;
            scene
        };
        let mut store = FrameSceneContext::default();
        store.bind("child-test");
        let mut request =
            json!({"frameResources":{"childLists":true,"scope":"child-test","ranges":[]}});
        let cold = store
            .encode(make(&mut engine, 0), Some(&request), 0)
            .unwrap();
        let records = tables(&cold);
        assert_eq!(records.len(), 1);
        let (table_id, data) = records[0];
        assert_eq!(data, frame_wire::encode(&ids).unwrap());
        request["frameResources"]["ranges"] = json!([[table_id, table_id]]);
        let warm = store
            .encode(make(&mut engine, 1), Some(&request), 0)
            .unwrap();
        assert!(tables(&warm).is_empty());
        assert!(warm.len() + data.len() <= cold.len() + 64);
        let old = store.encode(make(&mut engine, 1), None, 0).unwrap();
        assert!(tables(&old).is_empty());
        assert_ne!(
            source_request_key((1, false, false), &json!({})).unwrap(),
            source_request_key((1, false, false), &request).unwrap()
        );
    }
    #[test]
    fn canceled_clipped_packet_preserves_index_eligibility_for_the_terminal_pose() {
        use std::sync::atomic::{AtomicBool, Ordering};

        let (mut engine, options) = fixture();
        engine.bind_frame_scene_scope("clipped-pose").unwrap();
        let mut request: serde_json::Value = serde_json::from_str(&options).unwrap();
        request["rasterProfile"] = json!("analytic");
        request["captureViewport"] = json!({"x":0,"y":0,"w":64,"h":64});
        request["frameResources"] = json!({"clippedPoseTransport":true});
        engine
            .compile_gpu_packet_request(&request.to_string())
            .unwrap();
        assert!(engine.frame_scene.clipped_pose_transport());

        let canceled = Arc::new(AtomicBool::new(false));
        let probe = Arc::clone(&canceled);
        request["view"]["x"] = json!(1.125);
        let result = crate::render_cancellation::with_probe(
            move || probe.load(Ordering::Relaxed),
            || {
                engine.compile_gpu_packet_request_checked(&request.to_string(), |_| {
                    canceled.store(true, Ordering::Relaxed);
                    Ok(())
                })
            },
        );
        assert_eq!(result.unwrap_err(), "PREVIEW_CANCELLED");
        assert!(engine.frame_scene.clipped_pose_transport());

        request["frameResources"] = json!({});
        engine
            .compile_gpu_packet_request(&request.to_string())
            .unwrap();
        assert!(!engine.frame_scene.clipped_pose_transport());
    }
    #[test]
    fn source_demand_recovers_after_full_overview_fills_transfer_cache() {
        let document:crate::scene::Document=serde_json::from_value(json!({"schemaVersion":20,"id":"source","name":"source",
            "pages":[{"id":"page","name":"page","background":"#ffffff","children":["stage"]}],"nodes":{
            "stage":{"id":"stage","kind":"frame","width":3000,"height":2000,"blend":"pass-through","children":["a","b"]},
            "a":{"id":"a","kind":"rectangle","width":100,"height":100,"transform":[1,0,0,1,500,500],"fills":[{"kind":"solid","color":"#ff0000"}]},
            "b":{"id":"b","kind":"rectangle","width":100,"height":100,"transform":[1,0,0,1,1500,500],"fills":[{"kind":"solid","color":"#0000ff"}]}
        }})).unwrap();
        let descriptor = crate::scene_store::Descriptor {
            generation: "source:1:0".into(),
            document_id: "source".into(),
            nodes: 3,
            bytes: 1,
            footer_hash: [0; 32],
        };
        crate::capacity::with_source_storage_scope(true, || {
            let mut engine = crate::Engine::new();
            engine.load_source_document(document).unwrap();
            engine.bind_frame_scene_scope("overview-return").unwrap();
            let mut runtime = crate::source_compile::Runtime::default();
            let overview = json!({"pageId":"page","width":512,"height":512,"view":{"x":0,"y":0,"zoom":0.1},"rasterProfile":"figmaSubpixel","gpuViewport":{"x":0,"y":0,"w":512,"h":512}});
            runtime
                .compile(
                    &mut engine,
                    &descriptor,
                    "stage",
                    "page",
                    &overview.to_string(),
                )
                .unwrap();
            assert_eq!(runtime.stats["mode"], "complete");
            // A genuine retained transfer models the >64 MiB overview observed
            // in topology. It must not permanently disable local compilation.
            engine
                .frame_scene
                .intern(1, vec![7; 65 * 1024 * 1024])
                .unwrap();
            assert!(engine.frame_scene.bytes() > 64 * 1024 * 1024);
            let next = engine.frame_scene.next;
            let local = json!({"pageId":"page","width":64,"height":64,"view":{"x":-480,"y":-480,"zoom":1},"rasterProfile":"figmaSubpixel","gpuViewport":{"x":0,"y":0,"w":64,"h":64}});
            runtime
                .compile(
                    &mut engine,
                    &descriptor,
                    "stage",
                    "page",
                    &local.to_string(),
                )
                .unwrap();
            assert_eq!(runtime.stats["mode"], "demand", "{}", runtime.stats);
            assert_eq!(runtime.stats["residentAuthoredNodes"], 2);
            assert_eq!(runtime.stats["compiledSceneNodes"], 2);
            let resolved = runtime.stats["resolvedCompileNodes"].clone();
            assert_eq!(engine.frame_scene.scope, "overview-return");
            assert!(
                engine.frame_scene.next > next,
                "eviction must not reuse wire IDs"
            );
            assert!(
                engine.frame_scene.bytes()
                    + runtime.stats["contextMarginBytes"].as_u64().unwrap() as usize
                    <= 64 * 1024 * 1024
            );
            runtime
                .compile(
                    &mut engine,
                    &descriptor,
                    "stage",
                    "page",
                    &local.to_string(),
                )
                .unwrap();
            assert_eq!(runtime.stats["projectionRebuilds"], 1);
            assert_eq!(runtime.stats["projectionReuses"], 1);
            assert_eq!(runtime.stats["residentAuthoredNodes"], 2);
            assert_eq!(runtime.stats["compiledSceneNodes"], 2);
            assert_eq!(runtime.stats["resolvedCompileNodes"], resolved);
        });
    }
    #[test]
    fn identical_static_request_returns_before_scene_compilation() {
        let (mut engine, options) = fixture();
        engine.bind_frame_scene_scope("static-owner").unwrap();
        let first = engine.compile_gpu_packet_request(&options).unwrap();
        let before = engine.gpu_compile_cache_stats();
        let second = engine.compile_gpu_packet_request(&options).unwrap();
        let after = engine.gpu_compile_cache_stats();
        assert_eq!(first, second);
        assert_eq!(after["frameScene"]["compilations"], json!(1));
        assert_eq!(after["frameScene"]["sameRequestHits"], json!(1));
        assert_eq!(before["hits"], after["hits"]);
        assert_eq!(before["prepareReuses"], after["prepareReuses"]);
        assert!(engine.frame_scene.bytes() <= engine.frame_scene.limit());
    }
    #[test]
    fn static_cache_retargets_acks_and_retransmits_all_resources_for_a_new_receiver() {
        let (mut engine, options) = fixture();
        engine.bind_frame_scene_scope("ack-owner").unwrap();
        let first = engine.compile_gpu_packet_request(&options).unwrap();
        let mut request: serde_json::Value = serde_json::from_str(&options).unwrap();
        request["frameResources"] = json!({"scope":"ack-owner","ranges":[[1,u32::MAX]]});
        let second = engine
            .compile_gpu_packet_request(&request.to_string())
            .unwrap();
        assert_eq!(u32::from_le_bytes(second[20..24].try_into().unwrap()), 0);
        let payload = u32::from_le_bytes(first[20..24].try_into().unwrap()) as usize;
        assert!(payload > 0);
        let mut prefix = first[..first.len() - payload].to_vec();
        prefix[20..24].fill(0);
        assert_eq!(second, prefix);
        request["frameResources"] = json!({"scope":"fresh-receiver","ranges":"not consulted"});
        assert_eq!(
            engine
                .compile_gpu_packet_request(&request.to_string())
                .unwrap(),
            first
        );
        assert_eq!(engine.frame_scene.compilations, 1);
        assert_eq!(engine.frame_scene.reuses, 2);
        request["frameResources"] = json!({"scope":"ack-owner","ranges":[[2,1]]});
        assert!(
            engine
                .compile_gpu_packet_request(&request.to_string())
                .is_err()
        );
        assert_eq!(engine.frame_scene.reuses, 2);
    }
    #[test]
    fn partial_ack_replays_exact_records_and_full_ack_checks_cancellation_before_return() {
        let (mut engine, options) = fixture();
        engine.bind_frame_scene_scope("partial").unwrap();
        let first = engine.compile_gpu_packet_request(&options).unwrap();
        let frame = engine.frame_scene.cached.as_ref().unwrap();
        let payload = u32::from_le_bytes(first[20..24].try_into().unwrap()) as usize;
        let start = first.len() - payload;
        let id = u32::from_le_bytes(first[start..start + 4].try_into().unwrap());
        let length = u32::from_le_bytes(first[start + 5..start + 9].try_into().unwrap()) as usize;
        let partial = frame.emit(&[(id, id)]).unwrap();
        assert_eq!(&partial[start..], &first[start + 9 + length..]);
        assert!(!partial[start..].is_empty());
        assert_eq!(
            u32::from_le_bytes(partial[20..24].try_into().unwrap()) as usize,
            partial.len() - start
        );

        let seen = std::cell::Cell::new(false);
        let cancelled = crate::render_cancellation::with_probe(
            move || seen.replace(true),
            || frame.emit(&[(1, u32::MAX)]),
        );
        assert_eq!(cancelled.unwrap_err(), "PREVIEW_CANCELLED");
    }
    #[test]
    fn runtime_policy_camera_and_document_changes_revoke_the_static_compile_shortcut() {
        let (mut engine, options) = fixture();
        engine.bind_frame_scene_scope("invalidation").unwrap();
        engine.compile_gpu_packet_request(&options).unwrap();
        engine.compile_gpu_packet_request(&options).unwrap();
        engine.set_text_quantization(!engine.fonts.glyph_origin_quantization());
        engine.compile_gpu_packet_request(&options).unwrap();
        assert_eq!(engine.frame_scene.compilations, 2);
        engine.set_image_mips(!engine.image_mips());
        engine.compile_gpu_packet_request(&options).unwrap();
        assert_eq!(engine.frame_scene.compilations, 3);
        let mut camera: serde_json::Value = serde_json::from_str(&options).unwrap();
        camera["view"]["x"] = json!(0.25);
        engine
            .compile_gpu_packet_request(&camera.to_string())
            .unwrap();
        assert_eq!(engine.frame_scene.compilations, 4);
        // Returning to an older request cannot publish a prior frame sequence.
        engine.compile_gpu_packet_request(&options).unwrap();
        assert_eq!(engine.frame_scene.compilations, 5);
        engine.load_document(&json!({"schemaVersion":1,"id":"changed","name":"changed","pages":[{"id":"p","name":"p","background":"#123456","children":[]}],"nodes":{}}).to_string()).unwrap();
        engine.compile_gpu_packet_request(&options).unwrap();
        assert_eq!(engine.frame_scene.compilations, 6);
    }
    #[test]
    fn an_insufficient_host_allowance_disables_retention_without_rejecting_the_scene() {
        let (mut engine, options) = fixture();
        engine.bind_frame_scene_scope("small-host").unwrap();
        engine.frame_scene.limit_override = Some(256);
        assert!(engine.compile_gpu_packet_request(&options).is_ok());
        assert!(engine.frame_scene.cached.is_none());
        assert!(engine.compile_gpu_packet_request(&options).is_ok());
        assert_eq!(engine.frame_scene.compilations, 2);
        assert!(engine.frame_scene.bytes() <= 256);
    }
    #[test]
    fn compiled_node_identity_includes_actual_program_words_not_just_addresses_or_hashes() {
        let (mut engine, options) = fixture();
        let mut context = FrameSceneContext::default();
        context.bind("producer");
        let first = engine.compile_gpu_request(&options).unwrap();
        let mut changed = engine.compile_gpu_request(&options).unwrap();
        let path = &changed.nodes["r"].fill;
        if let Some(index) = path
            .area
            .as_ref()
            .map(|a| a.first as usize * 4)
            .or_else(|| path.analytic.as_ref().map(|a| a.first as usize * 4))
        {
            changed.curves[index] = f32::from_bits(changed.curves[index].to_bits() ^ 1);
        } else {
            let index = path.first as usize * 2;
            changed.vertices[index] = f32::from_bits(changed.vertices[index].to_bits() ^ 1);
        }
        context.encode(first, None, 0).unwrap();
        assert_eq!(context.entries.keys().filter(|k| k.kind == 2).count(), 1);
        context.encode(changed, None, 0).unwrap();
        assert_eq!(context.entries.keys().filter(|k| k.kind == 2).count(), 2);
    }
    #[test]
    fn revisions_keep_the_producer_and_new_engines_never_reuse_its_scope() {
        let receipt = |nonce: &str| {
            json!({"sessionGeneration":"session","canvasOwner":"canvas","documentIncarnation":"document","lane":"canvas","nonce":nonce}).to_string()
        };
        let mut context = FrameSceneContext::default();
        context.bind(&receipt("1"));
        let original = context.scope.clone();
        let first = context.intern(1, b"image".to_vec()).unwrap().0;
        context.bind(&receipt("2"));
        assert_eq!(context.scope, original);
        assert_eq!(context.intern(1, b"image".to_vec()).unwrap().0, first);
        let mut replacement = FrameSceneContext::default();
        replacement.bind(&receipt("2"));
        assert_ne!(replacement.scope, original);
    }
    #[test]
    fn semantic_identity_survives_transfer_eviction_but_not_changed_program_words() {
        let (mut engine, options) = fixture();
        let mut context = FrameSceneContext::default();
        context.bind("semantic-owner");
        context.limit_override = Some(64 * 1024);
        context
            .encode(engine.compile_gpu_request(&options).unwrap(), None, 0)
            .unwrap();
        let original = context.semantics["r"].id;
        let transport = context
            .entries
            .values()
            .map(|e| e.id)
            .collect::<HashSet<_>>();
        for i in 0..20 {
            context.intern(1, vec![i; 8192]).unwrap();
            assert!(context.bytes() <= context.limit());
        }
        assert!(context.entries.values().all(|e| !transport.contains(&e.id)));
        context
            .encode(engine.compile_gpu_request(&options).unwrap(), None, 0)
            .unwrap();
        assert_eq!(context.semantics["r"].id, original);
        let mut changed = engine.compile_gpu_request(&options).unwrap();
        let path = &changed.nodes["r"].fill;
        if let Some(area) = &path.area {
            let i = area.first as usize * 4;
            changed.curves[i] = f32::from_bits(changed.curves[i].to_bits() ^ 1);
        } else {
            let i = path.first as usize * 2;
            changed.vertices[i] = f32::from_bits(changed.vertices[i].to_bits() ^ 1);
        }
        context.encode(changed, None, 0).unwrap();
        assert_ne!(context.semantics["r"].id, original);
        assert!(context.bytes() <= context.limit());
    }
    #[test]
    fn semantic_ids_do_not_fragment_transfer_acknowledgements() {
        let mut frame = FrameSceneContext::default();
        frame.bind("dense-test");
        let mut ids = Vec::new();
        for i in 0..32u8 {
            frame.source_identity(&format!("n{i}"), vec![i]).unwrap();
            ids.push(frame.intern(2, vec![i]).unwrap().0);
        }
        assert_eq!(ids, (1..=32).collect::<Vec<_>>());
        let first = frame.source_identity("n1", vec![1]).unwrap();
        assert_ne!(first, frame.source_identity("n1", vec![0, 1]).unwrap());
    }
    #[test]
    fn cancelled_compilation_never_publishes_a_partial_packet_and_next_compile_recovers() {
        use std::{cell::Cell, rc::Rc};
        for stop in [0, 1, 3, 5, 8] {
            let (mut engine, options) = fixture();
            engine.bind_frame_scene_scope("cancelled-owner").unwrap();
            let calls = Rc::new(Cell::new(0));
            let counter = calls.clone();
            let result = crate::render_cancellation::with_probe(
                move || {
                    let n = counter.get();
                    counter.set(n + 1);
                    n >= stop
                },
                || engine.compile_gpu_packet_request(&options),
            );
            if calls.get() > stop {
                assert_eq!(result.unwrap_err(), "PREVIEW_CANCELLED");
            }
            let recovered = engine.compile_gpu_packet_request(&options).unwrap();
            let (mut fresh, _) = fixture();
            fresh.bind_frame_scene_scope("fresh-owner").unwrap();
            let expected = fresh.compile_gpu_packet_request(&options).unwrap();
            // Private transport/source IDs differ, geometry remains exact.
            let geometry = |bytes: Vec<u8>| {
                let word = |at| u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap()) as usize;
                let start = (24 + word(8) + 3) & !3;
                bytes[start..start + (word(12) + word(16)) * 4].to_vec()
            };
            assert_eq!(geometry(recovered), geometry(expected));
        }
    }
    #[test]
    fn image_semantics_survive_transport_eviction_without_embedding_uri_in_every_node_proof() {
        let (mut engine, options) = fixture();
        let mut context = FrameSceneContext::default();
        context.bind("image-semantic");
        let uri = "x".repeat(16384);
        let scene = |engine: &mut crate::Engine| {
            let mut scene = engine.compile_gpu_request(&options).unwrap();
            scene.nodes.get_mut("r").unwrap().fills[0].paint.image = Some(uri.clone().into());
            scene
        };
        context.encode(scene(&mut engine), None, 0).unwrap();
        let id = context.semantics["r"].id;
        assert!(context.semantics["r"].key.len() < uri.len());
        context.entries.clear();
        context.ages.clear();
        context.bytes = 0;
        context.encode(scene(&mut engine), None, 0).unwrap();
        assert_eq!(context.semantics["r"].id, id);
        assert_eq!(context.image_semantics.len(), 1);
        context
            .encode(engine.compile_gpu_request(&options).unwrap(), None, 0)
            .unwrap();
        assert!(context.image_semantics.is_empty());
        assert!(context.bytes() <= context.limit());
    }
    #[test]
    fn immutable_image_owners_skip_rescans_but_transfer_eviction_revokes_the_shortcut() {
        let mut context = FrameSceneContext::default();
        context.bind("owned-image");
        context.limit_override = Some(64 * 1024);
        let uri: Arc<str> = "x".repeat(8192).into();
        let (source, retained) = context.image_identity(&uri).unwrap();
        assert!(retained);
        let (transport, data) = context.intern_image(source, &uri, retained).unwrap();
        assert_eq!(context.image_identity(&uri).unwrap().0, source);
        let (again, shared) = context.intern_image(source, &uri, true).unwrap();
        assert_eq!(transport, again);
        assert!(Arc::ptr_eq(&data, &shared));
        assert_eq!(context.image_allocation_hits, 1);
        assert_eq!(context.image_transfer_hits, 1);
        // Equal content in an unowned allocation must not gain a pointer hint.
        let mut other: Arc<str> = "x".repeat(8192).into();
        assert_eq!(context.image_identity(&other).unwrap().0, source);
        assert_eq!(context.image_allocations.len(), 1);
        Arc::get_mut(&mut other).unwrap().make_ascii_uppercase();
        assert_ne!(context.image_identity(&other).unwrap().0, source);
        for i in 0..20 {
            context.intern(2, vec![i; 8192]).unwrap();
            assert!(context.bytes() <= context.limit());
        }
        assert!(!context.image_transfer_keys.contains_key(&source));
        let (next, restored) = context.intern_image(source, &uri, true).unwrap();
        assert_ne!(next, transport);
        assert_eq!(&*restored, &*data);
        context.bind("replacement-owner");
        assert!(context.image_allocations.is_empty());
        assert!(context.image_transfer_keys.is_empty());
    }
    #[test]
    fn equal_image_allocations_emit_one_resource_even_when_neither_can_be_retained() {
        for limit in [0, 4 * 1024 * 1024] {
            let (mut engine, options) = fixture();
            let mut scene = engine
                .compile_gpu_request_value(serde_json::from_str(&options).unwrap())
                .unwrap();
            let node = scene.nodes.get_mut("r").unwrap();
            let a: Arc<str> = Arc::from("test:image-a");
            let same: Arc<str> = Arc::from(a.as_ref());
            assert!(!Arc::ptr_eq(&a, &same));
            let paint = node.fills[0].clone();
            node.fills = [a.clone(), same.clone(), a, same, Arc::from("test:image-b")]
                .into_iter()
                .map(|uri| {
                    let mut p = paint.clone();
                    p.paint.image = Some(uri);
                    p
                })
                .collect();
            let mut ctx = FrameSceneContext::default();
            ctx.bind("owner");
            ctx.limit_override = Some(limit);
            let bytes = ctx.encode(scene, None, 1).unwrap();
            let word = |i| u32::from_le_bytes(bytes[i..i + 4].try_into().unwrap()) as usize;
            let mut ptr = (24 + word(8) + 3) & !3;
            ptr += 4 * (word(12) + word(16));
            let mut images = Vec::new();
            while ptr < bytes.len() {
                let n = word(ptr + 5);
                if bytes[ptr + 4] == 1 {
                    images.push(&bytes[ptr + 9..ptr + 9 + n])
                }
                ptr += 9 + n;
            }
            assert_eq!(
                images,
                [b"test:image-a".as_slice(), b"test:image-b".as_slice()]
            );
            assert!(ctx.bytes() <= limit);
        }
    }
    #[test]
    fn resources_are_bounded_without_turning_a_large_resource_into_document_rejection() {
        let mut context = FrameSceneContext::default();
        context.bind("bounded");
        let limit = 4 * 1024 * 1024;
        context.limit_override = Some(limit);
        let (id, _) = context.intern(1, vec![0; limit + 1]).unwrap();
        assert!(id > 0);
        assert_eq!(context.bytes, 0);
        for i in 0..8 {
            context.intern(1, vec![i; 1024 * 1024]).unwrap();
            assert!(context.bytes() <= limit);
        }
        assert!(context.entries.len() < 40);
    }
    fn open_packet(packet: &[u8]) -> Vec<u8> {
        if packet.starts_with(b"FGSZ") {
            assert_eq!(u32::from_le_bytes(packet[4..8].try_into().unwrap()), 1);
            lz4_flex::decompress_size_prepended(&packet[8..]).unwrap()
        } else {
            packet.to_vec()
        }
    }
    fn word_at(packet: &[u8], at: usize) -> usize {
        u32::from_le_bytes(packet[at..at + 4].try_into().unwrap()) as usize
    }
    #[test]
    fn excessive_curve_span_references_fall_back_to_the_original_inline_words() {
        let (mut engine, options) = fixture();
        let mut scene = engine
            .compile_gpu_request_value(serde_json::from_str(&options).unwrap())
            .unwrap();
        let shape = scene.nodes.get_mut("r").unwrap();
        shape.fill.first = 0;
        shape.fill.count = 0;
        shape.fill.area = None;
        shape.fill.analytic = None;
        let mut path = shape.fill.clone();
        scene.shadow_spread_paths.clear();
        scene.curves.clear();
        for index in 0..MAX_CURVE_SPANS {
            path.analytic = Some(crate::gpu::AnalyticPath {
                first: (index * 4) as u32,
                count: 1,
                bands: None,
            });
            scene
                .shadow_spread_paths
                .insert(index.to_string(), path.clone());
            scene
                .curves
                .extend((0..16).map(|word| (16 * index + word) as f32 * 0.25));
        }
        scene
            .shadow_spread_paths
            .insert("same geometry".into(), path.clone());
        assert_eq!(curve_partition(&scene).unwrap().len(), MAX_CURVE_SPANS);
        path.analytic.as_mut().unwrap().first = (MAX_CURVE_SPANS * 4) as u32;
        scene.shadow_spread_paths.insert("last".into(), path);
        scene.curves.extend([0.125; 16]);
        assert!(curve_partition(&scene).is_none());

        let mut expected = Vec::new();
        append_geometry(&mut expected, &scene.vertices);
        append_geometry(&mut expected, &scene.curves);
        let words = scene.curves.len();
        let mut context = FrameSceneContext::default();
        context.bind("oversized-curve-partition");
        let packet = context
            .encode(
                scene,
                Some(&json!({"frameResources":{"curvePrograms":true}})),
                1,
            )
            .unwrap();
        assert_eq!(word_at(&packet, 16), words);
        assert_eq!(geometry_section(&packet), expected);
    }
    fn geometry_section(packet: &[u8]) -> Vec<u8> {
        let packet = open_packet(packet);
        assert_eq!(&packet[..4], b"FGSC");
        let start = (24 + word_at(&packet, 8) + 3) & !3;
        let end = start + (word_at(&packet, 12) + word_at(&packet, 16)) * 4;
        assert_eq!(end + word_at(&packet, 20), packet.len());
        packet[start..end].to_vec()
    }
    fn curve_programs(packet: &[u8]) -> Vec<u8> {
        let packet = open_packet(packet);
        let mut at = (24 + word_at(&packet, 8) + 3) & !3;
        at += (word_at(&packet, 12) + word_at(&packet, 16)) * 4;
        let mut curves = Vec::new();
        while at < packet.len() {
            let kind = packet[at + 4];
            let len = word_at(&packet, at + 5);
            at += 9;
            if kind == 4 {
                curves.extend_from_slice(&packet[at..at + len]);
            }
            at += len;
        }
        curves
    }
    fn max_resource_id(packet: &[u8]) -> u32 {
        let packet = open_packet(packet);
        let mut at = (24 + word_at(&packet, 8) + 3) & !3;
        at += (word_at(&packet, 12) + word_at(&packet, 16)) * 4;
        let mut max = 0u32;
        while at < packet.len() {
            max = max.max(u32::from_le_bytes(packet[at..at + 4].try_into().unwrap()));
            at += 9 + word_at(&packet, at + 5);
        }
        max
    }
    fn pose_request(
        options: &serde_json::Value,
        lz4: bool,
        curves: bool,
        ack: Option<u32>,
    ) -> String {
        pose_request_with(options, lz4, curves, ack, false)
    }
    fn pose_request_with(
        options: &serde_json::Value,
        lz4: bool,
        curves: bool,
        ack: Option<u32>,
        curve_u16: bool,
    ) -> String {
        let mut request = options.clone();
        let mut resources = json!({"scope":"pose-packet","ranges":[]});
        if lz4 {
            resources["sceneLz4"] = json!(true);
        }
        if curves {
            resources["curvePrograms"] = json!(true);
        }
        if curve_u16 {
            resources["curveU16"] = json!(true);
        }
        if let Some(end) = ack {
            resources["ranges"] = json!([[1, end]]);
        }
        request["frameResources"] = resources;
        request.to_string()
    }
    #[test]
    fn clipped_board_pose_reuses_confirmed_curves_and_lz4_keeps_exact_geometry() {
        let mut nodes = serde_json::Map::new();
        let mut boards = Vec::new();
        for board_index in 0..3 {
            let board = format!("board-{board_index}");
            boards.push(board.clone());
            let mut children = Vec::new();
            for index in 0..16 {
                let id = format!("shape-{board_index}-{index}");
                children.push(id.clone());
                nodes.insert(
                    id.clone(),
                    json!({"id":id,"kind":"ellipse","width":28,"height":16,
                    "transform":[1,0,0,1,(index%4)*34,(index/4)*30],
                    "fills":[{"kind":"solid","color":"#2244bb"}],
                    "strokes":[{"width":1.25,"paint":{"kind":"solid","color":"#102030"}}]}),
                );
            }
            nodes.insert(board.clone(), json!({"id":board,"kind":"frame","width":150,"height":140,"clip":true,
                "blend":"pass-through","transform":[1,0,0,1,board_index*100,36],"children":children}));
        }
        let doc = json!({"schemaVersion":20,"id":"boards","name":"boards",
            "pages":[{"id":"p","name":"p","background":"#ffffff","children":boards}],"nodes":nodes});
        let options = json!({"pageId":"p","width":180,"height":120,"view":{"x":0.25,"y":0.125,"zoom":0.8},
            "rasterProfile":"figmaSubpixel","gpuViewport":{"x":0,"y":0,"w":180,"h":120}});
        let mut engine = crate::Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        engine.bind_frame_scene_scope("pose-packet").unwrap();
        let parsed = engine.parse_options(options.clone()).unwrap();
        let png_before = engine.render_png(&parsed).unwrap();
        let raw = engine
            .compile_gpu_packet_request(&pose_request(&options, false, false, None))
            .unwrap();
        let compressed = engine
            .compile_gpu_packet_request(&pose_request(&options, true, false, None))
            .unwrap();
        assert!(
            compressed.starts_with(b"FGSZ"),
            "inline pose should shrink, raw {}",
            raw.len()
        );
        assert!(compressed.len() < raw.len());
        assert_eq!(open_packet(&compressed), raw);
        assert_eq!(
            engine.frame_scene.compilations, 1,
            "lz4 is a transport of the cached scene"
        );
        let curves = engine
            .compile_gpu_packet_request(&pose_request(&options, true, true, None))
            .unwrap();
        let curve_packet = open_packet(&curves);
        assert_eq!(
            word_at(&curve_packet, 16),
            0,
            "confirmed blocks replace inline curves"
        );
        let inline_geometry = geometry_section(&raw);
        let curve_geometry = geometry_section(&curves);
        let vertices = word_at(&curve_packet, 12) * 4;
        assert_eq!(&curve_geometry[..vertices], &inline_geometry[..vertices]);
        assert_eq!(curve_programs(&curves), &inline_geometry[vertices..]);
        let ack = max_resource_id(&curves);
        assert!(
            engine
                .apply_interaction_transforms(
                    &[(
                        "board-0".into(),
                        crate::math::Transform([1., 0., 0., 1., 0.4, 36.35])
                    )]
                    .into()
                )
                .unwrap()
        );
        let png_hold = engine.render_png(&parsed).unwrap();
        assert_ne!(
            png_hold, png_before,
            "fractional board drag must reach the pixels"
        );
        let mut baked = doc.clone();
        baked["nodes"]["board-0"]["transform"] = json!([1.0, 0.0, 0.0, 1.0, 0.4, 36.35]);
        let mut fresh = crate::Engine::new();
        fresh.load_document(&baked.to_string()).unwrap();
        fresh.bind_frame_scene_scope("fresh-pose").unwrap();
        assert_eq!(
            fresh
                .render_png(&fresh.parse_options(options.clone()).unwrap())
                .unwrap(),
            png_hold
        );
        let posed = engine
            .compile_gpu_packet_request(&pose_request(&options, false, false, None))
            .unwrap();
        assert_eq!(
            geometry_section(&posed),
            geometry_section(
                &fresh
                    .compile_gpu_packet_request(&options.to_string())
                    .unwrap()
            )
        );
        let release = engine
            .compile_gpu_packet_request(&pose_request(&options, true, false, None))
            .unwrap();
        assert!(release.starts_with(b"FGSZ"));
        assert_eq!(
            open_packet(&release),
            posed,
            "release compresses inline curves without changing them"
        );
        let dragged = engine
            .compile_gpu_packet_request(&pose_request(&options, true, true, Some(ack)))
            .unwrap();
        let packet = engine.gpu_compile_cache_stats()["frameScene"]["packet"].clone();
        assert!(
            packet["curveOmittedBytes"].as_u64().unwrap() > 0,
            "{packet}"
        );
        assert_eq!(
            packet["wireGeometryBytes"],
            packet["vertexBytes"].as_u64().unwrap()
                + packet["inlineCurveBytes"].as_u64().unwrap()
                + packet["curveSentBytes"].as_u64().unwrap(),
            "{packet}"
        );
        assert_eq!(
            packet["resourceBytes"].as_u64().unwrap(),
            packet["curveResourceBytes"].as_u64().unwrap()
                + packet["nodeResourceBytes"].as_u64().unwrap()
                + packet["imageResourceBytes"].as_u64().unwrap()
                + packet["planResourceBytes"].as_u64().unwrap(),
            "{packet}"
        );
        assert!(
            packet["wireBytes"].as_u64().unwrap() < packet["sceneBytes"].as_u64().unwrap(),
            "{packet}"
        );
        assert!(
            dragged.len() * 2 < posed.len(),
            "acked drag {} should be well under inline {}",
            dragged.len(),
            posed.len()
        );
        assert_eq!(
            fresh
                .render_png(&fresh.parse_options(options.clone()).unwrap())
                .unwrap(),
            png_hold
        );
        assert!(
            engine
                .apply_interaction_transforms(
                    &[(
                        "board-0".into(),
                        crate::math::Transform([1., 0., 0., 1., 0., 36.])
                    )]
                    .into()
                )
                .unwrap()
        );
        assert_eq!(
            engine.render_png(&parsed).unwrap(),
            png_before,
            "undo restores the held pixels"
        );
        eprintln!(
            "pose-packet raw={} lz4={} curves={} release={} acked_drag={} omitted={} generated_geometry={}",
            raw.len(),
            compressed.len(),
            curves.len(),
            release.len(),
            dragged.len(),
            packet["curveOmittedBytes"],
            packet["geometryBytes"]
        );
    }
    fn expand_u16_bytes(bytes: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(bytes.len().saturating_mul(2));
        for chunk in bytes.chunks_exact(2) {
            let narrow = u16::from_le_bytes([chunk[0], chunk[1]]);
            out.extend_from_slice(&(narrow as f32).to_le_bytes());
        }
        out
    }
    fn fgcu_words(data: &[u8]) -> Vec<u8> {
        let version = word_at(data, 4) as u32;
        let count = word_at(data, 8);
        let (payload_at, ranges) = if version == 2 {
            let (directory, ranges) =
                read_lane_directory(&data[12..]).expect("curve lane directory");
            (12 + directory, ranges)
        } else {
            assert_eq!(version, 1);
            (12, Vec::new())
        };
        let mut payload = data[payload_at..payload_at + count * 2].to_vec();
        restore_lane_ranges(&mut payload, &ranges).unwrap();
        expand_u16_bytes(&payload)
    }
    fn expand_curve_words(packet: &[u8]) -> Vec<u8> {
        let packet = open_packet(packet);
        assert_eq!(&packet[..4], b"FGSC");
        let version = word_at(&packet, 4) as u32;
        assert!(
            version == 1 || version == 2 || version == 3,
            "version {version}"
        );
        let start = (24 + word_at(&packet, 8) + 3) & !3;
        let nv = word_at(&packet, 12);
        let nc = word_at(&packet, 16);
        let mut words = Vec::with_capacity((nv + nc) * 4);
        words.extend_from_slice(&packet[start..start + nv * 4]);
        let inline_at = start + nv * 4;
        if version == 2 || version == 3 {
            assert!(packet.len() >= inline_at + nc * 2);
            let mut inline = packet[inline_at..inline_at + nc * 2].to_vec();
            if version == 3 {
                let directory_at = inline_at + ((nc * 2 + 3) & !3);
                let (_, ranges) =
                    read_lane_directory(&packet[directory_at..]).expect("inline curve lanes");
                restore_lane_ranges(&mut inline, &ranges).unwrap();
            }
            words.extend(expand_u16_bytes(&inline));
        } else {
            words.extend_from_slice(&packet[inline_at..inline_at + nc * 4]);
        }
        let mut at = if version == 2 || version == 3 {
            inline_at + ((nc * 2 + 3) & !3)
        } else {
            inline_at + nc * 4
        };
        if version == 3 {
            at += read_lane_directory(&packet[at..])
                .expect("inline curve lanes")
                .0;
        }
        let mut curves = Vec::new();
        while at < packet.len() {
            let kind = packet[at + 4];
            let len = word_at(&packet, at + 5);
            at += 9;
            if kind == 4 {
                let data = &packet[at..at + len];
                if data.starts_with(b"FGCU") {
                    curves.extend(fgcu_words(data));
                } else {
                    curves.extend_from_slice(data);
                }
            }
            at += len;
        }
        if nc == 0 {
            words.extend_from_slice(&curves);
        }
        words
    }
    #[test]
    fn curve_u16_keeps_every_geometry_bit_and_shrinks_the_drag_packet() {
        let mut nodes = serde_json::Map::new();
        let mut boards = Vec::new();
        for board_index in 0..2 {
            let board = format!("board-{board_index}");
            boards.push(board.clone());
            let mut children = Vec::new();
            for index in 0..12 {
                let id = format!("shape-{board_index}-{index}");
                children.push(id.clone());
                nodes.insert(id.clone(), json!({"id":id,"kind":"polygon","points":8,"width":90,"height":70,
                    "transform":[1,0,0,1,(index%4) as f64 * 24. + 0.37,(index/4) as f64 * 20. + 0.19],
                    "fills":[{"kind":"solid","color":"#2244bb"}],
                    "strokes":[{"width":1.25,"paint":{"kind":"solid","color":"#102030"}}]}));
            }
            nodes.insert(board.clone(), json!({"id":board,"kind":"frame","width":140,"height":90,"clip":true,
                "blend":"pass-through","transform":[1,0,0,1,board_index*160,8],"children":children}));
        }
        let doc = json!({"schemaVersion":20,"id":"u16","name":"u16",
            "pages":[{"id":"p","name":"p","background":"#ffffff","children":boards}],"nodes":nodes});
        let options = json!({"pageId":"p","width":180,"height":120,"view":{"x":0.25,"y":0.125,"zoom":0.8},
            "rasterProfile":"figmaSubpixel"});
        let mut engine = crate::Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        engine.bind_frame_scene_scope("pose-packet").unwrap();
        let plain = engine
            .compile_gpu_packet_request(&pose_request(&options, true, false, None))
            .unwrap();
        let packed = engine
            .compile_gpu_packet_request(&pose_request_with(&options, true, true, None, true))
            .unwrap();
        assert!(
            packed.len() < plain.len(),
            "packed {} plain {}",
            packed.len(),
            plain.len()
        );
        assert_eq!(expand_curve_words(&packed), expand_curve_words(&plain));
        let ack = max_resource_id(&packed);
        assert!(
            engine
                .apply_interaction_transforms(
                    &[(
                        "board-0".into(),
                        crate::math::Transform([1., 0., 0., 1., 2.4, 8.35])
                    )]
                    .into()
                )
                .unwrap()
        );
        let dragged = engine
            .compile_gpu_packet_request(&pose_request_with(&options, true, true, None, true))
            .unwrap();
        let acked = engine
            .compile_gpu_packet_request(&pose_request_with(&options, true, true, Some(ack), true))
            .unwrap();
        let mut fresh = crate::Engine::new();
        let mut baked = doc.clone();
        baked["nodes"]["board-0"]["transform"] = json!([1.0, 0.0, 0.0, 1.0, 2.4, 8.35]);
        fresh.load_document(&baked.to_string()).unwrap();
        fresh.bind_frame_scene_scope("pose-packet").unwrap();
        let oracle = fresh
            .compile_gpu_packet_request(&pose_request_with(&options, true, true, None, true))
            .unwrap();
        assert_eq!(expand_curve_words(&dragged), expand_curve_words(&oracle));
        assert!(
            acked.len() < dragged.len(),
            "acked {} full {}",
            acked.len(),
            dragged.len()
        );
        let stats = engine.gpu_compile_cache_stats()["frameScene"]["packet"].clone();
        assert!(
            stats["wireGeometryBytes"].as_u64().unwrap() < stats["geometryBytes"].as_u64().unwrap(),
            "{stats}"
        );
        assert!(stats["curveOmittedBytes"].as_u64().unwrap() > 0, "{stats}");
        let parsed = engine.parse_options(json!({"pageId":"p","width":96,"height":64,"view":{"x":0.25,"y":0.125,"zoom":0.8},"rasterProfile":"figmaSubpixel"})).unwrap();
        let png = engine.render_png(&parsed).unwrap();
        assert_eq!(fresh.render_png(&fresh.parse_options(json!({"pageId":"p","width":96,"height":64,"view":{"x":0.25,"y":0.125,"zoom":0.8},"rasterProfile":"figmaSubpixel"})).unwrap()).unwrap(), png);
    }
    #[test]
    fn lane_permutation_restores_every_curve_byte() {
        let mut bytes = Vec::new();
        for word in 0..5_000u16 {
            bytes.extend((word.wrapping_mul(17) ^ 0x15a).to_le_bytes());
        }
        let original = bytes.clone();
        lane_plane(&mut bytes);
        assert_ne!(bytes, original);
        let mut restored = vec![0u8; bytes.len()];
        unlane_unplane(&bytes, &mut restored);
        assert_eq!(restored, original);
    }
    fn packet_records_lanes(packet: &[u8]) -> bool {
        let packet = open_packet(packet);
        if word_at(&packet, 4) == 3 {
            return true;
        }
        let version = word_at(&packet, 4);
        let start = (24 + word_at(&packet, 8) + 3) & !3;
        let inline_wire = if version == 2 || version == 3 {
            (word_at(&packet, 16) * 2 + 3) & !3
        } else {
            word_at(&packet, 16) * 4
        };
        let mut at = start + word_at(&packet, 12) * 4 + inline_wire;
        if version == 3 {
            at += read_lane_directory(&packet[at..])
                .map(|(n, _)| n)
                .unwrap_or(0);
        }
        while at + 9 <= packet.len() {
            let kind = packet[at + 4];
            let len = word_at(&packet, at + 5);
            if kind == 4 && packet[at + 9..].starts_with(b"FGCU") && word_at(&packet, at + 13) == 2
            {
                return true;
            }
            at += 9 + len;
        }
        false
    }
    #[test]
    fn rectangles_keep_interleaved_curves_and_large_polygons_record_lanes() {
        let mut rect_nodes = serde_json::Map::new();
        let mut children = Vec::new();
        for index in 0..12 {
            let id = format!("r{index}");
            children.push(id.clone());
            rect_nodes.insert(
                id.clone(),
                json!({"id":id,"kind":"rectangle","width":40,"height":24,
                "transform":[1,0,0,1,(index%4)*48,(index/4)*30],
                "fills":[{"kind":"solid","color":"#2244bb"}],
                "strokes":[{"width":1.25,"paint":{"kind":"solid","color":"#102030"}}]}),
            );
        }
        rect_nodes.insert(
            "board".into(),
            json!({"id":"board","kind":"frame","width":220,"height":120,"clip":true,
            "blend":"pass-through","transform":[1,0,0,1,8,8],"children":children}),
        );
        let rect_doc = json!({"schemaVersion":20,"id":"rects","name":"rects",
            "pages":[{"id":"p","name":"p","background":"#ffffff","children":["board"]}],"nodes":rect_nodes});
        let rect_options = json!({"pageId":"p","width":180,"height":120,"view":{"x":0.25,"y":0.125,"zoom":0.8},"rasterProfile":"analytic",
            "captureViewport":{"x":0,"y":0,"w":180,"h":120}});
        let mut rects = crate::Engine::new();
        rects.load_document(&rect_doc.to_string()).unwrap();
        rects.bind_frame_scene_scope("pose-packet").unwrap();
        let rect_plain = rects
            .compile_gpu_packet_request(&pose_request(&rect_options, true, false, None))
            .unwrap();
        let rect_packed = rects
            .compile_gpu_packet_request(&pose_request_with(&rect_options, true, true, None, true))
            .unwrap();
        assert!(
            !packet_records_lanes(&rect_packed),
            "small rectangle curves stay interleaved"
        );
        assert_eq!(
            expand_curve_words(&rect_packed),
            expand_curve_words(&rect_plain)
        );

        let mut nodes = serde_json::Map::new();
        let mut boards = Vec::new();
        for board_index in 0..2 {
            let board = format!("board-{board_index}");
            boards.push(board.clone());
            let mut children = Vec::new();
            for index in 0..3 {
                let id = format!("shape-{board_index}-{index}");
                children.push(id.clone());
                nodes.insert(
                    id.clone(),
                    json!({"id":id,"kind":"polygon","points":9,"width":200,"height":280,
                    "transform":[1,0,0,1,index as f64 * 36. + 3.37, 12.19],
                    "fills":[{"kind":"solid","color":"#2244bb"}],
                    "strokes":[{"width":1.25,"paint":{"kind":"solid","color":"#102030"}}]}),
                );
            }
            nodes.insert(board.clone(), json!({"id":board,"kind":"frame","width":900,"height":700,"clip":true,
                "blend":"pass-through","transform":[1,0,0,1,board_index*760,40],"children":children}));
        }
        let doc = json!({"schemaVersion":20,"id":"lanes","name":"lanes",
            "pages":[{"id":"p","name":"p","background":"#ffffff","children":boards}],"nodes":nodes});
        let options = json!({"pageId":"p","width":640,"height":480,"view":{"x":0.25,"y":0.125,"zoom":0.8},"rasterProfile":"analytic",
            "captureViewport":{"x":0,"y":0,"w":640,"h":480}});
        let mut engine = crate::Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        engine.bind_frame_scene_scope("pose-packet").unwrap();
        let plain = engine
            .compile_gpu_packet_request(&pose_request(&options, true, false, None))
            .unwrap();
        let packed = engine
            .compile_gpu_packet_request(&pose_request_with(&options, true, false, None, true))
            .unwrap();
        assert!(
            packet_records_lanes(&packed),
            "large polygon curves record lanes"
        );
        assert_eq!(expand_curve_words(&packed), expand_curve_words(&plain));
        assert!(
            packed.len() < plain.len(),
            "packed {} plain {}",
            packed.len(),
            plain.len()
        );
    }
    #[test]
    fn host_memory_policy_replaces_the_fixed_32_mib_resource_ceiling() {
        let mut context = FrameSceneContext::default();
        context.bind("host-capacity");
        assert_eq!(
            context.limit(),
            crate::capacity::memory_budget_bytes().min(usize::MAX as u64) as usize
        );
        assert!(context.limit() > 33 * 1024 * 1024 + 256);
        let (id, data) = context.intern(1, vec![7; 33 * 1024 * 1024]).unwrap();
        assert!(context.entries.values().any(|entry| entry.id == id));
        assert_eq!(context.bytes(), data.len() + 256);
        assert!(context.bytes() <= context.limit());
    }
}

#[cfg(test)]
mod cached_digest_tests {
    use super::*;
    #[derive(Default)]
    struct CountHasher(usize);
    impl Hasher for CountHasher {
        fn finish(&self) -> u64 {
            0
        }
        fn write(&mut self, bytes: &[u8]) {
            self.0 += bytes.len();
        }
    }
    #[test]
    fn rehashing_is_fixed_size_and_colliding_digests_cannot_authorize_different_resource_bytes() {
        let key = |kind, data: Vec<u8>| Key {
            kind,
            digest: 7,
            data: data.into(),
        };
        let small = key(5, vec![0]);
        let large = key(5, vec![0; 1024 * 1024]);
        let mut a = CountHasher::default();
        let mut b = CountHasher::default();
        small.hash(&mut a);
        large.hash(&mut b);
        assert_eq!(a.0, 9);
        assert_eq!(b.0, 9);
        let mut entries = HashMap::new();
        entries.insert(small, 1);
        entries.insert(large.clone(), 2);
        entries.insert(key(5, vec![1; 1024 * 1024]), 3);
        entries.insert(key(6, vec![0; 1024 * 1024]), 4);
        assert_eq!(entries.len(), 4);
        assert_eq!(entries.get(&key(5, vec![0; 1024 * 1024])), Some(&2));
        assert_eq!(entries.get(&large), Some(&2));
    }
    #[test]
    fn curve_slot_hints_require_the_original_bits_and_a_live_resource() {
        let mut frame = FrameSceneContext::default();
        frame.bind("curve-slot");
        let words = [1.0, 0.0, 2.0, 3.0];
        let original = frame.intern_curve(&words, None).unwrap().0;
        let mut different = words;
        different[1] = -0.0;
        let changed = frame.intern_curve(&different, Some(original)).unwrap().0;
        assert_ne!(original, changed);
        assert_eq!(
            frame.intern_curve(&words, Some(changed)).unwrap().0,
            original
        );
        let key = frame.curve_transfer_keys[&original].clone();
        frame.ages.remove(&frame.entries[&key].age);
        frame.evict_transfer(&key);
        assert_ne!(
            frame.intern_curve(&words, Some(original)).unwrap().0,
            original
        );
    }

    #[test]
    fn hits_and_eviction_keep_exact_resource_identity_under_the_configured_memory_limit() {
        let mut frame = FrameSceneContext::default();
        frame.bind("cache-proof");
        let limit = 4 * 1024 * 1024;
        frame.limit_override = Some(limit);
        let original = frame.intern(5, vec![0; 1024 * 1024]).unwrap().0;
        assert_eq!(frame.intern(5, vec![0; 1024 * 1024]).unwrap().0, original);
        assert_ne!(frame.intern(6, vec![0; 1024 * 1024]).unwrap().0, original);
        for i in 1..8 {
            frame.intern(5, vec![i; 1024 * 1024]).unwrap();
            assert!(frame.bytes() <= limit);
        }
        assert_ne!(frame.intern(5, vec![0; 1024 * 1024]).unwrap().0, original);
    }
}

#[cfg(test)]
mod single_pass_packet_tests {
    use super::*;
    use serde_json::json;

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct ReferenceNodeResource<'a> {
        node: &'a super::super::GpuNode,
        source_identity: u32,
    }

    fn extract_node_resources(packet: &[u8]) -> BTreeMap<u32, Vec<u8>> {
        let word = |at: usize| u32::from_le_bytes(packet[at..at + 4].try_into().unwrap()) as usize;
        let start = (24 + word(8) + 3) & !3;
        let mut cursor = start + (word(12) + word(16)) * 4;
        let mut out = BTreeMap::new();
        while cursor < packet.len() {
            let id = u32::from_le_bytes(packet[cursor..cursor + 4].try_into().unwrap());
            let kind = packet[cursor + 4];
            let len = word(cursor + 5);
            cursor += 9;
            if kind == 2 {
                out.insert(id, packet[cursor..cursor + len].to_vec());
            }
            cursor += len;
        }
        out
    }

    #[test]
    fn single_pass_node_encoding_matches_reference_wire_bytes_and_source_identities() {
        let img_a = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jhxsAAAAASUVORK5CYII=";
        let img_b = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
        let doc = json!({
            "schemaVersion": 20,
            "id": "parity",
            "name": "parity",
            "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["node", "group-1"]}],
            "nodes": {
                "node": {
                    "id": "node",
                    "kind": "rectangle",
                    "width": 120,
                    "height": 80,
                    "radius": 8.5,
                    "transform": [1, 0, 0, 1, 10.25, 20.0],
                    "fills": [
                        {"kind": "image", "color": "#ffffff", "image": img_a},
                        {"kind": "solid", "color": "#224466", "opacity": 0.75}
                    ],
                    "strokes": [{"width": 1.25, "paint": {"kind": "image", "color": "#ffffff", "image": img_b}}]
                },
                "sourceIdentity": {
                    "id": "sourceIdentity",
                    "kind": "ellipse",
                    "width": 44,
                    "height": 32,
                    "transform": [1, 0, 0, 1, 4.0, -0.0],
                    "fills": [{"kind": "solid", "color": "#aa3355"}],
                    "strokes": [{"width": 2.0, "paint": {"kind": "solid", "color": "#112233"}}]
                },
                "group-1": {
                    "id": "group-1",
                    "kind": "frame",
                    "width": 240,
                    "height": 180,
                    "clip": true,
                    "blend": "pass-through",
                    "transform": [1, 0, 0, 1, 0, 0],
                    "children": ["sourceIdentity"]
                }
            }
        });
        let options = json!({
            "pageId": "p",
            "width": 256,
            "height": 256,
            "view": {"x": 0.125, "y": -0.375, "zoom": 1.1},
            "rasterProfile": "figmaSubpixel"
        })
        .to_string();
        let mut engine = crate::Engine::new();
        engine.load_document(&doc.to_string()).unwrap();

        let mut ctx = FrameSceneContext::default();
        ctx.bind("single-pass-check");

        // Compile reference scene to inspect exact expected standalone `frame_wire::encode` bytes per node.
        let mut ref_scene = engine.compile_gpu_request(&options).unwrap();
        let packet_initial = ctx
            .encode(engine.compile_gpu_request(&options).unwrap(), None, 1)
            .unwrap();
        let emitted_initial = extract_node_resources(&packet_initial);
        assert_eq!(emitted_initial.len(), 3);

        // Verify every emitted NodeResource matches standalone `frame_wire::encode(&ReferenceNodeResource { .. })` byte-for-byte.
        let mut transport_by_uri = HashMap::<String, u32>::new();
        for (key, entry) in &ctx.entries {
            if key.kind == 1 {
                transport_by_uri
                    .insert(std::str::from_utf8(&key.data).unwrap().to_owned(), entry.id);
            }
        }
        for (name, node) in &mut ref_scene.nodes {
            for fill in &mut node.fills {
                if let Some(uri) = fill.paint.image.as_ref() {
                    fill.paint.image = Some(transport_by_uri[uri.as_ref()].to_string().into());
                }
            }
            for stroke in &mut node.strokes {
                if let Some(uri) = stroke.paint.paint.image.as_ref() {
                    stroke.paint.paint.image =
                        Some(transport_by_uri[uri.as_ref()].to_string().into());
                }
            }
            let source_id = ctx.semantics[name].id;
            let expected = frame_wire::encode(&ReferenceNodeResource {
                node,
                source_identity: source_id,
            })
            .unwrap();
            let found = emitted_initial.values().any(|actual| actual == &expected);
            assert!(found, "NodeResource wire bytes mismatch for {name}");
        }

        // Evict all transfer entries so subsequent image transport IDs diverge from semantic IDs (`source != id`),
        // and verify `source_identity` values stay 100% unchanged while new NodeResource bytes still match standalone encode.
        let saved_semantic_ids: BTreeMap<String, u32> = ctx
            .semantics
            .iter()
            .map(|(k, v)| (k.clone(), v.id))
            .collect();
        ctx.entries.clear();
        ctx.ages.clear();
        ctx.image_transfer_keys.clear();
        ctx.image_transfer_sources.clear();
        ctx.bytes = 0;

        let packet_evicted = ctx
            .encode(engine.compile_gpu_request(&options).unwrap(), None, 2)
            .unwrap();
        let after_semantic_ids: BTreeMap<String, u32> = ctx
            .semantics
            .iter()
            .map(|(k, v)| (k.clone(), v.id))
            .collect();
        assert_eq!(
            after_semantic_ids, saved_semantic_ids,
            "semantic IDs must survive transport eviction"
        );

        let emitted_evicted = extract_node_resources(&packet_evicted);
        let mut new_transport_by_uri = HashMap::<String, u32>::new();
        for (key, entry) in &ctx.entries {
            if key.kind == 1 {
                new_transport_by_uri
                    .insert(std::str::from_utf8(&key.data).unwrap().to_owned(), entry.id);
            }
        }
        let mut ref_scene_evicted = engine.compile_gpu_request(&options).unwrap();
        for (name, node) in &mut ref_scene_evicted.nodes {
            for fill in &mut node.fills {
                if let Some(uri) = fill.paint.image.as_ref() {
                    fill.paint.image = Some(new_transport_by_uri[uri.as_ref()].to_string().into());
                }
            }
            for stroke in &mut node.strokes {
                if let Some(uri) = stroke.paint.paint.image.as_ref() {
                    stroke.paint.paint.image =
                        Some(new_transport_by_uri[uri.as_ref()].to_string().into());
                }
            }
            let expected = frame_wire::encode(&ReferenceNodeResource {
                node,
                source_identity: ctx.semantics[name].id,
            })
            .unwrap();
            assert!(
                emitted_evicted.values().any(|actual| actual == &expected),
                "NodeResource wire bytes mismatch after eviction for {name}"
            );
        }
    }

    #[test]
    #[ignore = "isolated native CPU benchmark; run with --ignored --nocapture"]
    fn benchmark_5000_node_fgsc_packet_encode() {
        let mut nodes = serde_json::Map::new();
        let mut boards = Vec::new();
        for board_idx in 0..25 {
            let board_id = format!("board-{board_idx}");
            boards.push(board_id.clone());
            let mut children = Vec::with_capacity(200);
            for item_idx in 0..200 {
                let id = format!("n-{board_idx}-{item_idx}");
                children.push(id.clone());
                nodes.insert(
                    id.clone(),
                    json!({
                        "id": id,
                        "kind": if item_idx % 3 == 0 { "ellipse" } else { "rectangle" },
                        "width": 24,
                        "height": 18,
                        "radius": (item_idx % 6) as f64,
                        "transform": [1, 0, 0, 1, (item_idx % 20) * 28, (item_idx / 20) * 22],
                        "fills": [{"kind": "solid", "color": "#2b59c3"}],
                        "strokes": [{"width": 1.0, "paint": {"kind": "solid", "color": "#102030"}}]
                    }),
                );
            }
            nodes.insert(
                board_id.clone(),
                json!({
                    "id": board_id,
                    "kind": "frame",
                    "width": 580,
                    "height": 240,
                    "clip": true,
                    "blend": "pass-through",
                    "transform": [1, 0, 0, 1, (board_idx % 5) * 600, (board_idx / 5) * 260],
                    "children": children
                }),
            );
        }
        let doc = json!({
            "schemaVersion": 20,
            "id": "bench-5000",
            "name": "bench-5000",
            "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": boards}],
            "nodes": nodes
        });
        let options = json!({
            "pageId": "p",
            "width": 1280,
            "height": 800,
            "view": {"x": 0.0, "y": 0.0, "zoom": 0.4},
            "rasterProfile": "figmaSubpixel"
        })
        .to_string();
        let mut engine = crate::Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let probe_scene = engine.compile_gpu_request(&options).unwrap();
        assert_eq!(probe_scene.nodes.len(), 5025);
        drop(probe_scene);

        // Warmup
        for _ in 0..3 {
            let scene = engine.compile_gpu_request(&options).unwrap();
            let mut ctx = FrameSceneContext::default();
            ctx.bind("bench-cold");
            let _ = ctx.encode(scene, None, 1).unwrap();
        }

        let mut cold_ms = Vec::with_capacity(15);
        let mut cold_len = 0usize;
        for iter in 0..15 {
            let scene_copy = engine.compile_gpu_request(&options).unwrap();
            let mut ctx = FrameSceneContext::default();
            ctx.bind("bench-cold");
            let start = std::time::Instant::now();
            let out = ctx.encode(scene_copy, None, iter as u64 + 1).unwrap();
            cold_ms.push(start.elapsed().as_secs_f64() * 1000.0);
            cold_len = out.len();
        }
        cold_ms.sort_by(|a, b| a.total_cmp(b));

        let mut warm_ctx = FrameSceneContext::default();
        warm_ctx.bind("bench-warm");
        let first = warm_ctx
            .encode(engine.compile_gpu_request(&options).unwrap(), None, 1)
            .unwrap();
        let max_id = warm_ctx.next;
        let ack_req = json!({
            "frameResources": {
                "scope": "bench-warm",
                "ranges": [[1, max_id]]
            }
        });
        for _ in 0..3 {
            let scene = engine.compile_gpu_request(&options).unwrap();
            let _ = warm_ctx.encode(scene, Some(&ack_req), 2).unwrap();
        }
        let mut warm_ms = Vec::with_capacity(15);
        let mut warm_len = 0usize;
        for iter in 0..15 {
            let scene_copy = engine.compile_gpu_request(&options).unwrap();
            let start = std::time::Instant::now();
            let out = warm_ctx
                .encode(scene_copy, Some(&ack_req), iter as u64 + 10)
                .unwrap();
            warm_ms.push(start.elapsed().as_secs_f64() * 1000.0);
            warm_len = out.len();
        }
        warm_ms.sort_by(|a, b| a.total_cmp(b));
        // Paired A/B: legacy two-pass per-node encode + Arc<u8> intern vs optimized single-pass FrameSceneContext::encode
        let legacy_encode_scene = |mut scene: GpuScene, ctx: &mut FrameSceneContext| -> usize {
            let plan = scene.scene_plan();
            let vertices = std::mem::take(&mut scene.vertices);
            let curves = std::mem::take(&mut scene.curves);
            let mut nodes = std::mem::take(&mut scene.nodes);
            let order = plan.source_order.as_ref().unwrap();
            let mut source_ids = BTreeMap::<String, u32>::new();
            let mut w1 = frame_wire::Batch::new();
            let mut total_bytes = 0usize;
            for name in order {
                let node = nodes.get_mut(name).unwrap();
                let canonical = w1.encode_source(node).unwrap();
                let mut source_key = Vec::with_capacity(canonical.len() + 64);
                source_key.extend((canonical.len() as u32).to_le_bytes());
                source_key.extend(canonical);
                for path in path_meshes(node) {
                    let (data, first, count) = if let Some(area) = &path.area {
                        (&curves, area.first as usize * 4, area.count as usize * 4)
                    } else if let Some(analytic) = &path.analytic {
                        (
                            &curves,
                            analytic.first as usize * 4,
                            analytic.count as usize * 16,
                        )
                    } else {
                        (&vertices, path.first as usize * 2, path.count as usize * 2)
                    };
                    let values = &data[first..first + count];
                    source_key.extend((count as u32).to_le_bytes());
                    source_key.push(0);
                    append_geometry(&mut source_key, values);
                }
                let children = node
                    .children
                    .iter()
                    .map(|id| (id, source_ids.get(id).copied()))
                    .collect::<Vec<_>>();
                source_key.extend(w1.encode(&children).unwrap());
                let source_id = ctx.source_identity(name, source_key).unwrap();
                source_ids.insert(name.clone(), source_id);
                let encoded = w1
                    .encode(&ReferenceNodeResource {
                        node,
                        source_identity: source_id,
                    })
                    .unwrap();
                let digest = ctx.resource_hasher.hash_one((2u8, encoded.as_slice()));
                let arc_data: Arc<[u8]> = encoded.into();
                let key = Key {
                    kind: 2,
                    digest,
                    data: arc_data,
                };
                if let Some(existing) = ctx.entries.get_key_value(&key).map(|(k, _)| k.clone()) {
                    let (_, reused) = ctx.reuse_transfer(&existing).unwrap().unwrap();
                    total_bytes += reused.len();
                } else {
                    let (_, inserted) = ctx.intern_owned(2, digest, key.data).unwrap();
                    total_bytes += inserted.len();
                }
            }
            total_bytes
        };

        let mut legacy_cold_ms = Vec::with_capacity(15);
        for _ in 0..15 {
            let scene_copy = engine.compile_gpu_request(&options).unwrap();
            let mut ctx = FrameSceneContext::default();
            ctx.bind("bench-legacy-cold");
            let start = std::time::Instant::now();
            let bytes = legacy_encode_scene(scene_copy, &mut ctx);
            legacy_cold_ms.push(start.elapsed().as_secs_f64() * 1000.0);
            assert!(bytes > 0);
        }
        legacy_cold_ms.sort_by(|a, b| a.total_cmp(b));

        let mut legacy_warm_ctx = FrameSceneContext::default();
        legacy_warm_ctx.bind("bench-legacy-warm");
        let _ = legacy_encode_scene(
            engine.compile_gpu_request(&options).unwrap(),
            &mut legacy_warm_ctx,
        );
        let mut legacy_warm_ms = Vec::with_capacity(15);
        for _ in 0..15 {
            let scene_copy = engine.compile_gpu_request(&options).unwrap();
            let start = std::time::Instant::now();
            let bytes = legacy_encode_scene(scene_copy, &mut legacy_warm_ctx);
            legacy_warm_ms.push(start.elapsed().as_secs_f64() * 1000.0);
            assert!(bytes > 0);
        }
        legacy_warm_ms.sort_by(|a, b| a.total_cmp(b));

        assert!(warm_len < first.len());
        eprintln!(
            "FGSC 5025-node Rust encode A/B:\n  legacy two-pass nodes: cold median={:.2}ms p95={:.2}ms, warm median={:.2}ms p95={:.2}ms\n  optimized full packet: cold median={:.2}ms p95={:.2}ms ({} bytes), warm-ack median={:.2}ms p95={:.2}ms ({} bytes)",
            legacy_cold_ms[legacy_cold_ms.len() / 2],
            legacy_cold_ms[(legacy_cold_ms.len() * 95) / 100],
            legacy_warm_ms[legacy_warm_ms.len() / 2],
            legacy_warm_ms[(legacy_warm_ms.len() * 95) / 100],
            cold_ms[cold_ms.len() / 2],
            cold_ms[(cold_ms.len() * 95) / 100],
            cold_len,
            warm_ms[warm_ms.len() / 2],
            warm_ms[(warm_ms.len() * 95) / 100],
            warm_len,
        );
    }
}

#[cfg(test)]
mod perf_bench {
    use super::*;
    use serde_json::json;

    /// Isolated native CPU measurement of the packet encoder only. The scene is
    /// compiled outside every timed interval, so the numbers describe encode
    /// work and never a physical frame rate.
    #[test]
    #[ignore = "isolated native CPU benchmark; run with --ignored --nocapture"]
    fn benchmark_packet_encode_1000_nodes() {
        let mut nodes = serde_json::Map::new();
        let mut boards = Vec::new();
        for board_idx in 0..10 {
            let board_id = format!("board-{board_idx}");
            boards.push(board_id.clone());
            let mut children = Vec::with_capacity(100);
            for item_idx in 0..100 {
                let id = format!("n-{board_idx}-{item_idx}");
                children.push(id.clone());
                nodes.insert(
                    id.clone(),
                    json!({
                        "id": id,
                        "kind": if item_idx % 3 == 0 { "ellipse" } else { "rectangle" },
                        "width": 24,
                        "height": 18,
                        "radius": (item_idx % 6) as f64,
                        "transform": [1, 0, 0, 1, (item_idx % 20) * 28, (item_idx / 20) * 22],
                        "fills": [{"kind": "solid", "color": "#2b59c3"}],
                        "strokes": [{"width": 1.0, "paint": {"kind": "solid", "color": "#102030"}}]
                    }),
                );
            }
            nodes.insert(
                board_id.clone(),
                json!({
                    "id": board_id,
                    "kind": "frame",
                    "width": 580,
                    "height": 240,
                    "clip": true,
                    "blend": "pass-through",
                    "transform": [1, 0, 0, 1, (board_idx % 5) * 600, (board_idx / 5) * 260],
                    "children": children
                }),
            );
        }
        let doc = json!({
            "schemaVersion": 20,
            "id": "bench-1000",
            "name": "bench-1000",
            "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": boards}],
            "nodes": nodes
        });
        let options = json!({
            "pageId": "p",
            "width": 1280,
            "height": 800,
            "view": {"x": 0.0, "y": 0.0, "zoom": 0.4},
            "rasterProfile": "figmaSubpixel"
        })
        .to_string();
        let mut engine = crate::Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let probe = engine.compile_gpu_request(&options).unwrap();
        let node_count = probe.nodes.len();
        drop(probe);

        for _ in 0..3 {
            let scene = engine.compile_gpu_request(&options).unwrap();
            let mut ctx = FrameSceneContext::default();
            ctx.bind("bench-cold");
            let _ = ctx.encode(scene, None, 1).unwrap();
        }
        let rounds = 200;
        let mut cold_ms = Vec::with_capacity(rounds);
        let mut cold_len = 0usize;
        let mut cold_digest = 0u64;
        let mut warm_digest = 0u64;
        for iter in 0..rounds {
            let scene = engine.compile_gpu_request(&options).unwrap();
            let mut ctx = FrameSceneContext::default();
            ctx.bind("bench-cold");
            let start = std::time::Instant::now();
            let out = ctx.encode(scene, None, iter as u64 + 1).unwrap();
            cold_ms.push(start.elapsed().as_secs_f64() * 1000.0);
            cold_len = out.len();
            cold_digest = cold_digest.wrapping_add(out.iter().enumerate().fold(0u64, |a, (i, b)| {
                a.wrapping_add((*b as u64).wrapping_mul(i as u64 + 1))
            }));
        }
        cold_ms.sort_by(|a, b| a.total_cmp(b));

        let mut warm_ctx = FrameSceneContext::default();
        warm_ctx.bind("bench-warm");
        let first = warm_ctx
            .encode(engine.compile_gpu_request(&options).unwrap(), None, 1)
            .unwrap();
        let max_id = warm_ctx.next;
        let ack = json!({"frameResources": {"scope": "bench-warm", "ranges": [[1, max_id]]}});
        for _ in 0..3 {
            let scene = engine.compile_gpu_request(&options).unwrap();
            let _ = warm_ctx.encode(scene, Some(&ack), 2).unwrap();
        }
        let mut warm_ms = Vec::with_capacity(rounds);
        let mut warm_len = 0usize;
        for iter in 0..rounds {
            let scene = engine.compile_gpu_request(&options).unwrap();
            let start = std::time::Instant::now();
            let out = warm_ctx.encode(scene, Some(&ack), iter as u64 + 10).unwrap();
            warm_ms.push(start.elapsed().as_secs_f64() * 1000.0);
            warm_len = out.len();
            warm_digest = warm_digest.wrapping_add(out.iter().enumerate().fold(0u64, |a, (i, b)| {
                a.wrapping_add((*b as u64).wrapping_mul(i as u64 + 1))
            }));
        }
        warm_ms.sort_by(|a, b| a.total_cmp(b));
        assert!(warm_len < first.len());
        eprintln!(
            "BENCH nodes={node_count} cold median={:.3}ms p95={:.3}ms bytes={cold_len} digest={cold_digest:016x}/{warm_digest:016x} warm median={:.3}ms p95={:.3}ms bytes={warm_len}",
            cold_ms[cold_ms.len() / 2],
            cold_ms[(cold_ms.len() * 95) / 100],
            warm_ms[warm_ms.len() / 2],
            warm_ms[(warm_ms.len() * 95) / 100],
        );
        let p: Vec<u64> = PROFILE.iter().map(|a| a.load(std::sync::atomic::Ordering::Relaxed)).collect();
        eprintln!("PHASES(ns, {} cold+warm encodes): prep={} nodeloop={} frame_meta={} payload={} cache={}", rounds * 2 + 8, p[0], p[1], p[2], p[3], p[4]);
        eprintln!("  node: serialize={} geom+children+identity={} intern+record={} plan={}", p[7], p[8], p[6], p[9]);
    }
}

#[cfg(test)]
fn integer_curve_packet(words: usize, integer: bool) -> Vec<u8> {
    let mut packet = Vec::with_capacity(24 + words * 4);
    packet.extend_from_slice(b"FGSC");
    for value in [1u32, 0, 0, words as u32, 0] {
        packet.extend_from_slice(&value.to_le_bytes());
    }
    for index in 0..words {
        let value = if integer { (index % 1000) as f32 } else { 0.5 };
        packet.extend_from_slice(&value.to_le_bytes());
    }
    packet
}

#[test]
fn compact_large_scene_packet_keeps_curve_bits_and_leaves_small_packets_alone() {
    let inflate = |packet: &[u8]| -> Vec<u8> {
        assert_eq!(&packet[..4], b"FGSZ");
        lz4_flex::decompress_size_prepended(&packet[8..]).unwrap()
    };
    let small = integer_curve_packet(64, true);
    assert_eq!(compact_large_scene_packet(small.clone()).unwrap(), small);
    let raw = integer_curve_packet(262_144, true);
    assert!(raw.len() > 1024 * 1024);
    let compact = compact_large_scene_packet(raw.clone()).unwrap();
    assert!(
        compact.starts_with(b"FGSZ"),
        "repetitive curves must shrink"
    );
    assert!(
        compact.len() * 3 < raw.len(),
        "raw {} compact {}",
        raw.len(),
        compact.len()
    );
    assert_eq!(
        inflate(&compact),
        raw,
        "inflation restores the original FGSC bytes"
    );
    assert_eq!(
        compact_large_scene_packet(compact.clone()).unwrap(),
        compact,
        "a wrapped packet is not wrapped again"
    );
    let fractional = integer_curve_packet(262_144, false);
    let wrapped = compact_large_scene_packet(fractional.clone()).unwrap();
    assert!(wrapped.starts_with(b"FGSZ"));
    assert_eq!(inflate(&wrapped), fractional);
}
