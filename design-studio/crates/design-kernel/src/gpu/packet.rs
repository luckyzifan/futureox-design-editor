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
    collections::{BTreeMap, HashMap, hash_map::RandomState},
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
struct ChildrenSource<'a>(
    &'a [String],
    &'a HashMap<&'a str, u32, foldhash::quality::RandomState>,
);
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
const LRU_NONE: u32 = u32::MAX;

struct LruNode {
    prev: u32,
    next: u32,
    key: Option<Key>,
}

/// Intrusive doubly-linked slab LRU (`TAOCP` Vol. 1 §2.2.5) replacing
/// `BTreeMap<u64, Key>`. Every touch, eviction, and removal is `O(1)` with
/// zero heap node allocations and zero `Key` clones on cache hits.
struct TransferLru {
    nodes: Vec<LruNode>,
    free: Vec<u32>,
    head: u32,
    tail: u32,
}

impl Default for TransferLru {
    fn default() -> Self {
        Self {
            nodes: Vec::new(),
            free: Vec::new(),
            head: LRU_NONE,
            tail: LRU_NONE,
        }
    }
}

impl TransferLru {
    #[inline]
    fn push_back(&mut self, key: Key) -> u32 {
        let slot = match self.free.pop() {
            Some(s) => {
                let n = &mut self.nodes[s as usize];
                n.prev = self.tail;
                n.next = LRU_NONE;
                n.key = Some(key);
                s
            }
            None => {
                let s = self.nodes.len() as u32;
                self.nodes.push(LruNode {
                    prev: self.tail,
                    next: LRU_NONE,
                    key: Some(key),
                });
                s
            }
        };
        if self.tail != LRU_NONE {
            self.nodes[self.tail as usize].next = slot;
        } else {
            self.head = slot;
        }
        self.tail = slot;
        slot
    }

    #[inline]
    fn touch(&mut self, slot: u32) {
        if self.tail == slot {
            return;
        }
        let (prev, next) = {
            let n = &self.nodes[slot as usize];
            (n.prev, n.next)
        };
        if prev != LRU_NONE {
            self.nodes[prev as usize].next = next;
        } else {
            self.head = next;
        }
        if next != LRU_NONE {
            self.nodes[next as usize].prev = prev;
        }
        let old_tail = self.tail;
        self.nodes[slot as usize].prev = old_tail;
        self.nodes[slot as usize].next = LRU_NONE;
        if old_tail != LRU_NONE {
            self.nodes[old_tail as usize].next = slot;
        } else {
            self.head = slot;
        }
        self.tail = slot;
    }

    #[inline]
    fn remove(&mut self, slot: u32) -> Option<Key> {
        let (prev, next, key) = {
            let n = &mut self.nodes[slot as usize];
            (n.prev, n.next, n.key.take())
        };
        key.as_ref()?;
        if prev != LRU_NONE {
            self.nodes[prev as usize].next = next;
        } else {
            self.head = next;
        }
        if next != LRU_NONE {
            self.nodes[next as usize].prev = prev;
        } else {
            self.tail = prev;
        }
        self.free.push(slot);
        key
    }

    #[inline]
    fn pop_front(&mut self) -> Option<Key> {
        let head = self.head;
        if head == LRU_NONE {
            return None;
        }
        self.remove(head)
    }

    #[inline]
    fn tail_key(&self) -> Option<&Key> {
        if self.tail == LRU_NONE {
            None
        } else {
            self.nodes[self.tail as usize].key.as_ref()
        }
    }

    #[cfg(test)]
    fn clear(&mut self) {
        self.nodes.clear();
        self.free.clear();
        self.head = LRU_NONE;
        self.tail = LRU_NONE;
    }
}

struct Entry {
    id: u32,
    lru_slot: u32,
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
struct EncodeRequest<'a> {
    frame_key: String,
    frame_resources: Option<&'a serde_json::Value>,
    curve_programs: bool,
    child_lists: bool,
}
fn fields_request_json(fields: &BTreeMap<&String, &serde_json::Value>) -> Result<String, String> {
    serde_json::to_string(fields).map_err(|e| e.to_string())
}
fn request_key_from_fields_json(
    curve_programs: bool,
    child_lists: bool,
    fields_json: &str,
) -> String {
    format!("[{},{},{}]", curve_programs, child_lists, fields_json)
}
fn frame_key_from_fields_json(revision: u64, fields_json: &str) -> String {
    format!("[{},{}]", revision, fields_json)
}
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
    // The receiver must advertise the layout of any cached packet again.
    // Acknowledgement ranges themselves never enter an identity or key.
    Ok((
        revision,
        request_key_from_fields_json(
            curve_resources_requested(Some(fields)),
            child_lists_requested(Some(fields)),
            &fields_request_json(&semantic)?,
        ),
    ))
}
fn frame_resource_requested(request: Option<&serde_json::Value>, key: &str) -> bool {
    request
        .and_then(|value| value.get("frameResources"))
        .and_then(|value| value.get(key))
        .and_then(serde_json::Value::as_bool)
        == Some(true)
}

const CURVE_RESOURCE: u8 = 4;
const CHILD_LIST_RESOURCE: u8 = 5;

fn child_lists_requested(request: Option<&serde_json::Value>) -> bool {
    frame_resource_requested(request, "childLists")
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
    frame_resources: Option<&serde_json::Value>,
) -> Result<Vec<(u32, u32)>, String> {
    let acknowledged = frame_resources;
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
    frame_resource_requested(request, "curvePrograms")
}

fn scene_lz4_requested(request: Option<&serde_json::Value>) -> bool {
    frame_resource_requested(request, "sceneLz4")
}

fn curve_u16_requested(request: Option<&serde_json::Value>) -> bool {
    frame_resource_requested(request, "curveU16")
}

/// Exact integers in `0..=65535` become little-endian `u16`s. Any other word,
/// including signed zero, keeps the original `f32` bits by declining the pack.
fn try_u16_payload(bytes: &[u8]) -> Result<Option<Vec<u8>>, String> {
    if bytes.len() < 32 || !bytes.len().is_multiple_of(4) {
        return Ok(None);
    }
    let mut out = Vec::with_capacity(bytes.len() / 2);
    for (index, chunk) in bytes.as_chunks::<4>().0.iter().enumerate() {
        if index.is_multiple_of(4096) {
            crate::render_cancellation::checkpoint()?;
        }
        let word = f32::from_le_bytes(*chunk);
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
    if !bytes.len().is_multiple_of(2) {
        return Ok(None);
    }
    let mut words = Vec::with_capacity(bytes.len() / 2);
    for (index, chunk) in bytes.as_chunks::<2>().0.iter().enumerate() {
        if index.is_multiple_of(8192) {
            crate::render_cancellation::checkpoint()?;
        }
        words.push(u16::from_le_bytes(*chunk));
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
    let compressed = crate::protocol::compress_lz4_prepend_size(&packet);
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
    entries: rustc_hash::FxHashMap<Key, Entry>,
    lru: TransferLru,
    bytes: usize,
    // Only transferable resources occupy the receiver's acknowledgement
    // ranges. Node/image comparison IDs live in their own scope-local space.
    next: u32,
    next_semantic: u32,
    clock: u64,
    frame: u32,
    frame_key: Option<String>,
    resource_hasher: RandomState,
    semantics: HashMap<String, SemanticEntry, foldhash::quality::RandomState>,
    image_semantics: HashMap<Arc<str>, u32, foldhash::quality::RandomState>,
    semantic_bytes: usize,
    semantic_hits: u64,
    // Numeric addresses are private lookup hints backed by the strong Arc key
    // in image_semantics. They are never dereferenced or accepted from callers.
    image_allocations: rustc_hash::FxHashMap<usize, u32>,
    image_transfer_keys: rustc_hash::FxHashMap<u32, Key>,
    image_transfer_sources: rustc_hash::FxHashMap<u32, u32>,
    curve_transfer_keys: rustc_hash::FxHashMap<u32, Key>,
    node_transfer_keys: rustc_hash::FxHashMap<u32, Key>,
    last_curve_ids: Arc<[u32]>,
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
            let Some(key) = self.lru.pop_front() else {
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
        let ranges = acknowledged_ranges(&self.scope, fields.get("frameResources"))?;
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
        revision: (u64, bool, bool),
        key: &str,
        frame_resources: Option<&serde_json::Value>,
    ) -> Result<Option<Vec<u8>>, String> {
        let Some(frame) = self
            .cached
            .as_ref()
            .filter(|frame| frame.key.0 == revision && frame.key.1.as_str() == key)
        else {
            return Ok(None);
        };
        let bytes = frame.emit(&acknowledged_ranges(&self.scope, frame_resources)?)?;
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
        let Some(entry) = self.entries.get(key) else {
            return Ok(None);
        };
        self.clock = self
            .clock
            .checked_add(1)
            .ok_or("Frame resource clock exhausted")?;
        let id = entry.id;
        let slot = entry.lru_slot;
        self.lru.touch(slot);
        Ok(Some((id, key.data.clone())))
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
            .get(&BorrowedKey { kind, digest, data } as &dyn KeyLookup)
        {
            self.clock = self
                .clock
                .checked_add(1)
                .ok_or("Frame resource clock exhausted")?;
            let id = entry.id;
            let slot = entry.lru_slot;
            let payload = entry.key.data.clone();
            self.lru.touch(slot);
            return Ok((id, payload));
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
                let Some(old) = self.lru.pop_front() else {
                    break;
                };
                self.evict_transfer(&old);
            }
            if kind == CURVE_RESOURCE {
                self.curve_transfer_keys.insert(id, key.clone());
            } else if kind == 2 {
                self.node_transfer_keys.insert(id, key.clone());
            }
            let lru_slot = self.lru.push_back(key.clone());
            self.entries.insert(
                key.clone(),
                Entry {
                    id,
                    lru_slot,
                    bytes,
                    key,
                },
            );
            self.bytes += bytes;
        }
        Ok((id, data))
    }
    fn evict_transfer(&mut self, key: &Key) {
        if let Some(entry) = self.entries.remove(key) {
            self.lru.remove(entry.lru_slot);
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
                let Some(old) = self.lru.pop_front() else {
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
            if let Some(entry) = self.entries.get(&key) {
                self.clock = self
                    .clock
                    .checked_add(1)
                    .ok_or("Frame resource clock exhausted")?;
                let id = entry.id;
                let slot = entry.lru_slot;
                self.lru.touch(slot);
                self.image_transfer_hits += 1;
                return Ok((id, key.data));
            }
            self.image_transfer_keys.remove(&source);
            self.image_transfer_sources
                .retain(|_, owner| *owner != source);
        }
        let result = self.intern_slice(1, uri.as_bytes())?;
        if retained {
            if let Some(key) = self.lru.tail_key().cloned() {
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
    /// Also reports the retained entry's transfer ID, so the node loop does not
    /// have to look the same string key up again for its node resource.
    fn source_identity_slice(
        &mut self,
        name: &str,
        key: &[u8],
    ) -> Result<(u32, Option<u32>), String> {
        if let Some(old) = self.semantics.get(name) {
            if old.key.as_slice() == key {
                self.semantic_hits += 1;
                return Ok((old.id, Some(old.transfer_id)));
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
        self.insert_source_identity(name, key).map(|(id, _)| id)
    }
    fn allocate_semantic_id(&mut self) -> Result<u32, String> {
        self.next_semantic = self
            .next_semantic
            .checked_add(1)
            .ok_or("Frame semantic ID exhausted")?;
        Ok(self.next_semantic)
    }
    /// Returns the new identity and, when the entry stays retained, the
    /// transfer ID it starts from.
    fn insert_source_identity(
        &mut self,
        name: &str,
        key: Vec<u8>,
    ) -> Result<(u32, Option<u32>), String> {
        if let Some(old) = self.semantics.remove(name) {
            self.semantic_bytes -= old.charge;
        }
        let id = self.allocate_semantic_id()?;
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
                let Some(old) = self.lru.pop_front() else {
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
            return Ok((id, Some(0)));
        }
        Ok((id, None))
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
        scene: GpuScene,
        request: Option<&serde_json::Value>,
        revision: u64,
        previous_curves: &[u32],
        previous_plan: Option<Box<FlatPlan>>,
    ) -> Result<Vec<u8>, String> {
        let shared = request.and_then(|r| r.get("prepareViewport")).is_some();
        // Borrow semantic fields; a large ACK must never be cloned only to be
        // removed from the frame key immediately afterwards.
        let frame_key_map = request
            .and_then(|r| r.as_object())
            .into_iter()
            .flat_map(|r| r.iter())
            .filter(|(key, _)| {
                key.as_str() != "frameResources"
                    && (!shared || !["gpuViewport", "width", "height"].contains(&key.as_str()))
            })
            .collect::<BTreeMap<_, _>>();
        let frame_key = frame_key_from_fields_json(revision, &fields_request_json(&frame_key_map)?);
        let frame_resources = request.and_then(|r| r.get("frameResources"));
        self.encode_prepared(
            scene,
            EncodeRequest {
                frame_key,
                frame_resources,
                curve_programs: curve_resources_requested(request),
                child_lists: child_lists_requested(request),
            },
            previous_curves,
            previous_plan,
        )
    }
    fn encode_prepared(
        &mut self,
        mut scene: GpuScene,
        request: EncodeRequest<'_>,
        previous_curves: &[u32],
        previous_plan: Option<Box<FlatPlan>>,
    ) -> Result<Vec<u8>, String> {
        let EncodeRequest {
            frame_key,
            frame_resources,
            curve_programs,
            child_lists,
        } = request;
        if self.frame_key.as_ref() != Some(&frame_key) {
            self.frame = self
                .frame
                .checked_add(1)
                .ok_or("Frame sequence exhausted")?;
            self.frame_key = Some(frame_key);
        }
        let ranges = acknowledged_ranges(&self.scope, frame_resources)?;
        let mut cache_key = self.pending_request.take();
        let cache_limit = self.limit();
        let flat_plan = self.flat_plan_enabled && cache_key.is_some();
        let mut resources = Vec::new();
        let mut resource_charge = 0usize;
        let mut pending_resources = Vec::new();
        let mut payload_len = 0usize;
        let mut included = rustc_hash::FxHashSet::default();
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
        let plan = PacketPlan::prepare(&scene, flat_plan, previous_plan);
        let curve_spans = if !self.scope.is_empty() && curve_programs {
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
            ids: Arc<[u32]>,
        }
        let mut curve_ids = rustc_hash::FxHashMap::default();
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
                ids: ids.into(),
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
            let active_curves: rustc_hash::FxHashSet<_> = curve_ids.values().copied().collect();
            let obsolete: Vec<_> = self
                .curve_transfer_keys
                .iter()
                .filter(|(id, _)| !active_curves.contains(id))
                .map(|(_, key)| key.clone())
                .collect();
            for key in obsolete {
                self.evict_transfer(&key);
            }
        }
        // Admitted image identities already own and compare the complete URI.
        // Only an over-budget image needs a second, packet-local content table.
        let mut unretained_images =
            HashMap::<Arc<str>, (u32, u32), foldhash::quality::RandomState>::default();
        let mut image_addresses = rustc_hash::FxHashMap::<usize, (u32, u32)>::default();
        let mut image_transports = rustc_hash::FxHashMap::<u32, u32>::default();
        // Every paint that resolves to one source identity carries the same
        // decimal label. Format it once per frame instead of once per paint.
        let mut image_labels = rustc_hash::FxHashMap::<u32, Arc<str>>::default();
        // A container's identity includes every compiled child, including
        // empty/cull transitions. Its own paint/program equality alone cannot
        // certify a retained subtree after a descendant edit.
        let order = plan.source_order()?;
        let mut node_resources: Vec<(&str, u32)> = Vec::with_capacity(order.len());
        // Only a bound frame can retain a node identity for a later request.
        // Unbound IDs still advance in the same order and must never wrap.
        let retain_identity = !self.scope.is_empty();
        let mut source_ids =
            HashMap::<&str, u32, foldhash::quality::RandomState>::with_capacity_and_hasher(
                if retain_identity { order.len() } else { 0 },
                foldhash::quality::RandomState::default(),
            );
        let mut wire = frame_wire::Batch::new();
        let share_children = !self.scope.is_empty() && child_lists;
        let compiled_count = nodes.len();
        let mut source_key = Vec::with_capacity(if retain_identity { 1024 } else { 0 });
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
                        let label = match image_labels.get(&source) {
                            Some(label) => Arc::clone(label),
                            None => {
                                let label: Arc<str> = Arc::from(source.to_string());
                                image_labels.insert(source, Arc::clone(&label));
                                label
                            }
                        };
                        paint.image = Some(label);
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
                for fx in &mut node.shader_effects {
                    image(&mut fx.paint.paint)?
                }
            }
            source_key.clear();
            if mismatched_image {
                if retain_identity {
                    wire.append_node_source(node, &mut source_key)?;
                }
                let mut idx = 0usize;
                let mut transport = |paint: &mut Paint| {
                    if paint.image.is_some() {
                        let id = transport_images[idx];
                        idx += 1;
                        paint.image = Some(match image_labels.get(&id) {
                            Some(label) => Arc::clone(label),
                            None => Arc::from(id.to_string()),
                        });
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
                for fx in &mut node.shader_effects {
                    transport(&mut fx.paint.paint)
                }
                wire.begin_node_resource(node, false)?;
            } else if !retain_identity {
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
                // Validate every span before skipping the canonical byte copy.
                let word_count = u32::try_from(count).map_err(|_| "Invalid program span")?;
                if !retain_identity {
                    continue;
                }
                source_key.extend_from_slice(&word_count.to_le_bytes());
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
            let (source_id, retained_transfer) = if retain_identity {
                if node.children.is_empty() {
                    source_key.extend_from_slice(&[7, 0]);
                } else {
                    wire.append_aux(
                        &ChildrenSource(&node.children, &source_ids),
                        &mut source_key,
                    )?;
                }
                let identity = self.source_identity_slice(name, &source_key)?;
                source_ids.insert(name.as_str(), identity.0);
                identity
            } else {
                (self.allocate_semantic_id()?, None)
            };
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
            let prev_tid = retained_transfer.unwrap_or(0);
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
                if retained_transfer.is_some()
                    && let Some(sem) = self.semantics.get_mut(name)
                {
                    sem.transfer_id = entry.0;
                }
                entry
            };
            record(id, 2, &data)?;
            node_resources.push((name.as_str(), id));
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
        // Node names are unique, so an unstable sort produces the same order
        // without allocating the stable sort's scratch buffer.
        node_resources.sort_unstable_by(|a, b| a.0.cmp(&b.0));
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
        for (id, kind, data) in pending_resources {
            crate::render_cancellation::checkpoint()?;
            append_resource(&mut bytes, id, kind, &data)?;
        }
        crate::render_cancellation::checkpoint()?;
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
                    let Some(old) = self.lru.pop_front() else {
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
        Ok(bytes)
    }
}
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
        curve_u16: bool,
        scene_lz4: bool,
        raw: Vec<u8>,
        compile_ms: f64,
        encode_ms: f64,
    ) -> Result<Vec<u8>, String> {
        let pack_started = packet_clock();
        let raw = if curve_u16 {
            repack_scene_curves(raw)?
        } else {
            raw
        };
        let scene_bytes = raw.len() as u64;
        let info = inspect_fgsc(&raw);
        let bytes = if scene_lz4 {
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
        let curve_programs = curve_resources_requested(Some(&fields));
        let child_lists = child_lists_requested(Some(&fields));
        let curve_u16 = curve_u16_requested(Some(&fields));
        let scene_lz4 = scene_lz4_requested(Some(&fields));
        if object.get("gpuPoseLeaf").is_some() {
            let omit_images = object
                .get("frameResources")
                .and_then(|v| v.get("omitImages"))
                .and_then(serde_json::Value::as_bool)
                == Some(true);
            let serde_json::Value::Object(mut compiler_fields) = fields else {
                unreachable!("validated object");
            };
            compiler_fields.remove("frameResources");
            compiler_fields.remove("gpuDensePaint");
            let compile_started = packet_clock();
            let mut scene =
                self.compile_gpu_request_value(serde_json::Value::Object(compiler_fields))?;
            accept(&scene)?;
            let compile_ms = packet_millis(compile_started);
            let encode_started = packet_clock();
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
                    for fx in &mut node.shader_effects {
                        if fx.paint.paint.image.is_some() {
                            fx.paint.paint.image = Some(sentinel.clone());
                        }
                    }
                }
            }
            let raw = scene.into_packet()?;
            return self.deliver_scene_packet(
                curve_u16,
                scene_lz4,
                raw,
                compile_ms,
                packet_millis(encode_started),
            );
        }
        let clipped_pose_transport = !self.frame_scene.scope.is_empty()
            && object.get("captureViewport").is_some()
            && object
                .get("rasterProfile")
                .and_then(serde_json::Value::as_str)
                == Some("analytic")
            && object
                .get("frameResources")
                .and_then(|value| value.get("clippedPoseTransport"))
                .and_then(serde_json::Value::as_bool)
                == Some(true);
        // Release can cancel a superseded packet for the same clipped lane.
        // Keep its established index eligibility until the lane's contract
        // changes, so that cancellation cannot force a whole-page rebuild.
        self.frame_scene.clipped_pose_transport &= clipped_pose_transport;
        let semantic_json = if self.frame_scene.scope.is_empty() {
            None
        } else {
            let semantic = object
                .iter()
                .filter(|(key, _)| key.as_str() != "frameResources")
                .collect::<BTreeMap<_, _>>();
            Some(fields_request_json(&semantic)?)
        };
        let frame_fields_json =
            if self.frame_scene.scope.is_empty() || !object.contains_key("prepareViewport") {
                None
            } else {
                let semantic = object
                    .iter()
                    .filter(|(key, _)| {
                        key.as_str() != "frameResources"
                            && !["gpuViewport", "width", "height"].contains(&key.as_str())
                    })
                    .collect::<BTreeMap<_, _>>();
                Some(fields_request_json(&semantic)?)
            };
        let request_key = if semantic_json.is_some()
            && object
                .get("animation")
                .is_none_or(serde_json::Value::is_null)
        {
            let key = request_key_from_fields_json(
                curve_programs,
                child_lists,
                semantic_json.as_deref().unwrap_or("{}"),
            );
            (key.len() <= 65536).then_some(key)
        } else {
            None
        };
        if let (Some(revision), Some(key)) = (self.static_scene_revision(), request_key.as_deref())
        {
            if let Some(bytes) =
                self.frame_scene
                    .reuse(revision, key, object.get("frameResources"))?
            {
                self.frame_scene.clipped_pose_transport = clipped_pose_transport;
                return self.deliver_scene_packet(curve_u16, scene_lz4, bytes, 0., 0.);
            }
        }
        // Only the most recent successful exact request can short-circuit.
        // A different camera, invalidation or failure cannot revive an old
        // frame sequence, and no ACK dictionary participates in compilation.
        let previous = self.frame_scene.cached.take();
        let previous_curves: Arc<[u32]> = if curve_programs {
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
            Arc::default()
        };
        let previous_plan = previous.and_then(|frame| frame.flat_plan);
        self.frame_scene.compilations += 1;
        let dense = match object.get("gpuDensePaint") {
            None => false,
            Some(serde_json::Value::Bool(value)) => *value,
            _ => return Err("Invalid dense source paint option".into()),
        };
        let serde_json::Value::Object(mut compiler_fields) = fields else {
            unreachable!("validated object");
        };
        let frame_resources = compiler_fields.remove("frameResources");
        compiler_fields.remove("gpuDensePaint");
        let compile_started = packet_clock();
        let mut scene =
            self.compile_gpu_request_value(serde_json::Value::Object(compiler_fields))?;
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
                curve_u16,
                scene_lz4,
                raw,
                compile_ms,
                packet_millis(encode_started),
            );
        }
        self.frame_scene.pending_request = request_key
            .and_then(|key| self.static_scene_revision().map(|revision| (revision, key)));
        let frame_fields = frame_fields_json
            .as_deref()
            .or(semantic_json.as_deref())
            .unwrap_or("{}");
        let frame_key = frame_key_from_fields_json(self.geo_revision, frame_fields);
        let encoded = self.frame_scene.encode_prepared(
            scene,
            EncodeRequest {
                frame_key,
                frame_resources: frame_resources.as_ref(),
                curve_programs,
                child_lists,
            },
            &previous_curves,
            previous_plan,
        );
        if encoded.is_ok() {
            self.frame_scene.clipped_pose_transport = clipped_pose_transport;
        }
        self.reserve_render_cache_bytes();
        let raw = encoded?;
        self.deliver_scene_packet(
            curve_u16,
            scene_lz4,
            raw,
            compile_ms,
            packet_millis(encode_started),
        )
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
mod tests;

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
mod single_pass_packet_tests;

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
