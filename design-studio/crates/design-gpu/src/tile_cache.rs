//! Dirty-region tile cache over the native compositor.
//!
//! Every edit currently recomposites the whole viewport. This module splits
//! the output into fixed device-pixel tiles (matching the kernel's
//! [`futureox_design_kernel::tile_stack`] addressing), fingerprints the scene
//! inputs that can influence each tile, and re-composites only tiles whose
//! fingerprint changed. Unchanged tiles are replayed from cached presented
//! bytes, so the assembled frame is byte-identical to a full re-render.
//!
//! The fingerprint has two layers:
//!
//! * a **global key** — every input that affects all pixels at once (viewport
//!   transform, background, raster flags, colour management). A change here
//!   drops the whole cache: panning or zooming honestly pays a full repaint
//!   rather than faking a hit.
//! * a **per-tile key** — every node whose *influence rectangle* covers the
//!   tile, each contributing a SHA-256 of its serialized GPU command form
//!   plus the exact analytic curve segments it references (indices alone
//!   would alias when another node shifts the shared curve buffer).
//!   `TileCache::node_keys` memoises those per-node digests by node content,
//!   so an edit re-serializes and re-hashes only the nodes it changed.
//!
//! Influence rectangles start at each node's compiled working rect (which
//! already includes effect bleed and stroke margins) and are widened by two
//! rules before use:
//!
//! 1. A mask child's edits change its consumer's output across the consumer's
//!    whole rect (outside the mask, content is hidden) — the mask inherits the
//!    consumer's rect.
//! 2. Backdrop samplers (background blur, glass) read their capture region and
//!    emit across their own rect — any node overlapping a capture inherits the
//!    sampler's rect, covering both directions of the dependency.
//!
//! Dirty tiles are recomposited through the kernel's cropped compiler
//! (`compile_gpu_region`, command version 8), which preserves the camera and
//! composed matrices bit-for-bit. An analytic SDR scene whose curves overrun
//! one native scene can also seed a cold cache through those bounded crops.
//! Anything this module cannot serve — pixel-preview resampling, presentation
//! crops, oversized viewports —
//! returns an error the caller answers with the ordinary full-frame path; it
//! never silently substitutes different pixels.
use crate::device::{
    MAX_COMMANDS, MAX_SCENE_CURVE_WORDS, MAX_SCENE_NODES, NativeGpu, RenderedFrame,
    SCENE_WORK_BUDGET_ERROR, present_bytes,
};
use futureox_design_kernel::fidelity::RasterProfile;
use futureox_design_kernel::gpu::{GpuNode, GpuScene};
use futureox_design_kernel::math::{Point, Rect};
use futureox_design_kernel::scene::selected_backdrop;
use futureox_design_kernel::tile_stack::TILE_SIZE;
use futureox_design_kernel::{Engine, RenderOptions};
use serde::Serialize;
use serde::ser::{
    SerializeMap, SerializeSeq, SerializeStruct, SerializeStructVariant, SerializeTuple,
    SerializeTupleStruct, SerializeTupleVariant, Serializer,
};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::time::Instant;

/// Cache upper bound: a viewport larger than this many tiles falls back to
/// the full-frame path instead of growing host memory without limit.
const MAX_CACHE_TILES: usize = 512;
/// Cached tile payloads keyed by device tile coordinate.
type TileFrames = HashMap<(i32, i32), (Vec<u8>, Option<Vec<f32>>)>;

type Key = [u8; 32];

struct CachedTile {
    key: Key,
    /// Presented RGBA8 bytes for the tile's on-screen rectangle.
    rgba: Vec<u8>,
    /// Presented linear samples for managed scenes.
    linear: Option<Vec<f32>>,
}

/// Counters for honest reporting: what was reused, what was repainted, and
/// what forced the slow path.
#[derive(Clone, Debug, Default, Serialize)]
pub struct TileCacheStats {
    pub tiles_total: usize,
    pub tiles_cached: usize,
    pub tiles_rendered: usize,
    /// Full-frame compositions: cold cache or global-key invalidation.
    pub full_frames: usize,
    /// SHA-256 fingerprinting + influence computation time.
    pub key_ms: f64,
    /// Per-node content fingerprints (serialized command bytes plus the
    /// analytic curve words they reference).
    pub fingerprint_ms: f64,
    /// Scene compile time (full scene plus per-tile crops).
    pub compile_ms: f64,
    /// Whole render call, including assembly.
    pub render_ms: f64,
    pub cache_bytes: usize,
}

pub struct TileCache {
    entries: HashMap<(i32, i32), CachedTile>,
    global_key: Option<(Key, bool)>,
    /// Per-node fingerprints; see [`TileCache::node_keys`].
    fingerprints: HashMap<String, NodeFingerprint>,
    pub stats: TileCacheStats,
}

/// One visible device tile: grid address plus its on-screen rectangle
/// (partial at the right/bottom viewport edges).
#[derive(Clone, Copy)]
struct Tile {
    col: i32,
    row: i32,
    rect: Rect,
}

fn tiles_for(width: u32, height: u32) -> Vec<Tile> {
    let side = TILE_SIZE as u32;
    let mut tiles = Vec::new();
    let mut row = 0;
    let mut y = 0;
    while y < height {
        let mut col = 0;
        let mut x = 0;
        while x < width {
            let w = side.min(width - x);
            let h = side.min(height - y);
            tiles.push(Tile {
                col,
                row,
                rect: Rect::new(x as i32, y as i32, w, h),
            });
            x += side;
            col += 1;
        }
        y += side;
        row += 1;
    }
    tiles
}

fn digest(parts: &[&[u8]]) -> Key {
    let mut hasher = Sha256::new();
    for part in parts {
        hasher.update(part);
    }
    hasher.finalize().into()
}

fn f64_key(v: f64) -> [u8; 8] {
    v.to_bits().to_le_bytes()
}

/// Everything that can change every pixel at once. The viewport transform is
/// compared bit-exactly so a camera nudge never borrows stale tiles.
fn global_key(scene: &GpuScene) -> Result<Key, String> {
    // Top-level painter order is not contained in any node's own command.
    let roots = serde_json::to_vec(&scene.roots).map_err(|e| e.to_string())?;
    let managed = scene
        .color_management
        .as_ref()
        .map(|settings| serde_json::to_string(settings).map_err(|e| e.to_string()))
        .transpose()?;
    let color: &[u8] = managed.as_deref().map_or(b"none", |s| s.as_bytes());
    Ok(digest(&[
        b"global-v2",
        &scene.width.to_le_bytes(),
        &scene.height.to_le_bytes(),
        &scene.extent.x.to_le_bytes(),
        &scene.extent.y.to_le_bytes(),
        &scene.extent.w.to_le_bytes(),
        &scene.extent.h.to_le_bytes(),
        &f64_key(scene.view.x),
        &f64_key(scene.view.y),
        &f64_key(scene.view.zoom),
        scene.background.as_bytes(),
        &[u8::from(scene.transparent), u8::from(scene.grid)],
        &[u8::from(scene.checkerboard)],
        &scene.checkerboard_size.to_le_bytes(),
        &roots,
        &[
            u8::from(scene.float_compositing),
            u8::from(scene.coherent_samples),
            u8::from(scene.backdrop_samples),
            u8::from(scene.integrated_blur),
            u8::from(scene.software_raster),
        ],
        color,
    ]))
}

/// Capture region of a backdrop-sampling node: its own rect union the
/// `backdrop_box` neighbourhood it reads.
fn capture_rect(n: &GpuNode) -> Rect {
    let base = n.rect;
    if futureox_design_kernel::scene::selected_backdrop(&n.effects).is_none() {
        return base;
    }
    let (x, y, w, h) = (
        n.backdrop_box[0].floor() as i32,
        n.backdrop_box[1].floor() as i32,
        n.backdrop_box[2].ceil().max(0.) as i32,
        n.backdrop_box[3].ceil().max(0.) as i32,
    );
    base.union(Rect::new(x, y, w as u32, h as u32))
}

fn curve_slice(scene: &GpuScene, first: u32, count: u32) -> &[f32] {
    // GPU storage addresses count vec4 words; the backing Vec counts f32s.
    let range = (first as usize).checked_mul(4).and_then(|start| {
        (count as usize)
            .checked_mul(4)
            .and_then(|len| start.checked_add(len).map(|end| start..end))
    });
    range.and_then(|range| scene.curves.get(range)).unwrap_or(&[])
}

/// Visit the exact curve words a node references, in the order the byte
/// encoding fed them to the hash.
fn visit_curves(scene: &GpuScene, n: &GpuNode, mut push: impl FnMut(u32)) {
    let mut emit = |first: u32, count: u32| {
        for value in curve_slice(scene, first, count) {
            push(value.to_bits());
        }
    };
    if let Some(area) = &n.fill.area {
        emit(area.first, area.count);
    }
    if let Some(analytic) = &n.fill.analytic {
        // Legacy analytic paths count segments, each occupying four vec4s.
        emit(analytic.first, analytic.count.saturating_mul(4));
    }
    for stroke in &n.strokes {
        if let Some(area) = &stroke.path.area {
            emit(area.first, area.count);
        }
        if let Some(analytic) = &stroke.path.analytic {
            emit(analytic.first, analytic.count.saturating_mul(4));
        }
    }
}

fn curves_bits(scene: &GpuScene, n: &GpuNode) -> Vec<u8> {
    let mut bits = Vec::new();
    visit_curves(scene, n, |word| {
        bits.extend_from_slice(&word.to_le_bytes());
    });
    bits
}

/// Per-node content fingerprint: the serialized GPU command node plus the
/// exact analytic curve segments it references.
fn node_key(scene: &GpuScene, n: &GpuNode) -> Result<Key, String> {
    let json = serde_json::to_string(n).map_err(|e| e.to_string())?;
    let curves = curves_bits(scene, n);
    Ok(digest(&[json.as_bytes(), &curves]))
}

/// Cheap content digest that decides whether [`node_key`] must be recomputed.
///
/// Rebuilding a node's JSON text and hashing it costs microseconds and ran on
/// every frame. This visits the same value tree through its `Serialize` impl
/// and folds it into two 64-bit lanes as tagged words instead — no allocation
/// and no float formatting. Every field name, container boundary, string
/// length and primitive bit pattern the JSON text would expose also changes
/// the digest, so a digest hit replays the exact previous key and only a
/// digest change re-serializes the node.
fn node_content_digest(scene: &GpuScene, n: &GpuNode) -> Option<u128> {
    let mut digest = ContentDigest::new();
    n.serialize(DigestSerializer { digest: &mut digest }).ok()?;
    visit_curves(scene, n, |word| digest.word(u64::from(word)));
    Some(digest.finish())
}

// Value kinds: every serialized value writes its kind before its payload, so
// the digest distinguishes `0` from `0.0`, an empty list from a missing field
// and every other shape change the JSON text would show.
const KIND_BOOL: u8 = 1;
const KIND_INT: u8 = 2;
const KIND_F32: u8 = 3;
const KIND_F64: u8 = 4;
const KIND_CHAR: u8 = 5;
const KIND_STR: u8 = 6;
const KIND_BYTES: u8 = 7;
const KIND_NONE: u8 = 8;
const KIND_SOME: u8 = 9;
const KIND_UNIT: u8 = 10;
const KIND_UNIT_STRUCT: u8 = 11;
const KIND_UNIT_VARIANT: u8 = 12;
const KIND_NEWTYPE_STRUCT: u8 = 13;
const KIND_NEWTYPE_VARIANT: u8 = 14;
const KIND_SEQ: u8 = 15;
const KIND_SEQ_END: u8 = 17;
const KIND_TUPLE: u8 = 18;
const KIND_TUPLE_END: u8 = 20;
const KIND_TUPLE_STRUCT: u8 = 21;
const KIND_TUPLE_VARIANT: u8 = 22;
const KIND_MAP: u8 = 23;
const KIND_MAP_END: u8 = 26;
const KIND_STRUCT: u8 = 27;
const KIND_STRUCT_END: u8 = 29;
const KIND_STRUCT_VARIANT: u8 = 30;

/// Two-lane multiply-xor digest. This is a change detector, not an
/// adversarial-resistance hash: a digest collision could only skip a
/// re-hash, so 128 bits of lane state keeps that far below the SHA-256
/// collision bound of the key it guards.
struct ContentDigest {
    lo: u64,
    hi: u64,
}

impl ContentDigest {
    const MIX: u64 = 0x9e37_79b9_7f4a_7c15;

    fn new() -> Self {
        ContentDigest {
            lo: 0x243f_6a88_85a3_08d3,
            hi: 0x1319_8a2e_0370_7344,
        }
    }

    #[inline]
    fn word(&mut self, value: u64) {
        self.lo = (self.lo ^ value).wrapping_mul(Self::MIX).rotate_left(29);
        self.hi = self.hi.rotate_left(31).wrapping_add(value).wrapping_mul(3);
    }

    /// Value plus its kind in one mix. Distinct shapes that the JSON text
    /// would separate (`0` vs `0.0`, present vs absent) stay separate here.
    #[inline]
    fn tagged(&mut self, kind: u8, value: u64) {
        let word = value.rotate_left(13) ^ (u64::from(kind) << 58);
        self.lo = (self.lo ^ word).wrapping_mul(Self::MIX).rotate_left(29);
        self.hi = self.hi.rotate_left(31).wrapping_add(word).wrapping_mul(3);
    }

    /// Container boundary marker: no payload, distinct from every value.
    #[inline]
    fn kind(&mut self, kind: u8) {
        self.lo = self.lo.rotate_left(11) ^ u64::from(kind).wrapping_mul(Self::MIX);
        self.hi = self.hi.rotate_left(17).wrapping_add(u64::from(kind) | 0x100);
    }

    fn bytes(&mut self, bytes: &[u8]) {
        self.word(bytes.len() as u64);
        self.raw(bytes);
    }

    fn raw(&mut self, bytes: &[u8]) {
        let mut chunks = bytes.chunks_exact(8);
        for chunk in &mut chunks {
            self.word(u64::from_le_bytes(
                chunk.try_into().expect("eight-byte chunk"),
            ));
        }
        let tail = chunks.remainder();
        if !tail.is_empty() {
            let mut word = [0u8; 8];
            word[..tail.len()].copy_from_slice(tail);
            self.word(u64::from_le_bytes(word));
        }
    }

    fn finish(self) -> u128 {
        let lo = self.lo ^ self.hi.rotate_left(32);
        let hi = self.hi ^ lo.rotate_left(21);
        (u128::from(hi) << 64) | u128::from(lo)
    }
}

/// Error type for [`DigestSerializer`]. The visitor itself cannot fail; a
/// `Serialize` impl that reports an error only costs the memo hit for that
/// node, which then falls back to the ordinary JSON key every frame.
#[derive(Debug)]
struct DigestError(String);

impl std::fmt::Display for DigestError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for DigestError {}

impl serde::ser::Error for DigestError {
    fn custom<T: std::fmt::Display>(message: T) -> Self {
        DigestError(message.to_string())
    }
}

/// `serde::Serializer` that feeds [`ContentDigest`].
struct DigestSerializer<'a> {
    digest: &'a mut ContentDigest,
}

impl DigestSerializer<'_> {
    fn int(self, bits: u64) -> Result<(), DigestError> {
        self.digest.tagged(KIND_INT, bits);
        Ok(())
    }
}

impl Serializer for DigestSerializer<'_> {
    type Ok = ();
    type Error = DigestError;
    type SerializeSeq = Self;
    type SerializeTuple = Self;
    type SerializeTupleStruct = Self;
    type SerializeTupleVariant = Self;
    type SerializeMap = Self;
    type SerializeStruct = Self;
    type SerializeStructVariant = Self;

    fn serialize_bool(self, value: bool) -> Result<(), DigestError> {
        self.digest.tagged(KIND_BOOL, u64::from(value));
        Ok(())
    }
    fn serialize_i8(self, value: i8) -> Result<(), DigestError> {
        self.int(value as i64 as u64)
    }
    fn serialize_i16(self, value: i16) -> Result<(), DigestError> {
        self.int(value as i64 as u64)
    }
    fn serialize_i32(self, value: i32) -> Result<(), DigestError> {
        self.int(value as i64 as u64)
    }
    fn serialize_i64(self, value: i64) -> Result<(), DigestError> {
        self.int(value as u64)
    }
    fn serialize_u8(self, value: u8) -> Result<(), DigestError> {
        self.int(u64::from(value))
    }
    fn serialize_u16(self, value: u16) -> Result<(), DigestError> {
        self.int(u64::from(value))
    }
    fn serialize_u32(self, value: u32) -> Result<(), DigestError> {
        self.int(u64::from(value))
    }
    fn serialize_u64(self, value: u64) -> Result<(), DigestError> {
        self.int(value)
    }
    fn serialize_f32(self, value: f32) -> Result<(), DigestError> {
        self.digest.tagged(KIND_F32, u64::from(value.to_bits()));
        Ok(())
    }
    fn serialize_f64(self, value: f64) -> Result<(), DigestError> {
        self.digest.tagged(KIND_F64, value.to_bits());
        Ok(())
    }
    fn serialize_char(self, value: char) -> Result<(), DigestError> {
        self.digest.tagged(KIND_CHAR, u64::from(value as u32));
        Ok(())
    }
    fn serialize_str(self, value: &str) -> Result<(), DigestError> {
        self.digest.tagged(KIND_STR, value.len() as u64);
        self.digest.raw(value.as_bytes());
        Ok(())
    }
    fn serialize_bytes(self, value: &[u8]) -> Result<(), DigestError> {
        self.digest.tagged(KIND_BYTES, value.len() as u64);
        self.digest.raw(value);
        Ok(())
    }
    fn serialize_none(self) -> Result<(), DigestError> {
        self.digest.kind(KIND_NONE);
        Ok(())
    }
    fn serialize_some<T: ?Sized + Serialize>(self, value: &T) -> Result<(), DigestError> {
        self.digest.kind(KIND_SOME);
        value.serialize(self)
    }
    fn serialize_unit(self) -> Result<(), DigestError> {
        self.digest.kind(KIND_UNIT);
        Ok(())
    }
    fn serialize_unit_struct(self, name: &'static str) -> Result<(), DigestError> {
        self.digest.kind(KIND_UNIT_STRUCT);
        self.digest.bytes(name.as_bytes());
        Ok(())
    }
    fn serialize_unit_variant(
        self,
        _name: &'static str,
        _index: u32,
        variant: &'static str,
    ) -> Result<(), DigestError> {
        self.digest.kind(KIND_UNIT_VARIANT);
        self.digest.bytes(variant.as_bytes());
        Ok(())
    }
    fn serialize_newtype_struct<T: ?Sized + Serialize>(
        self,
        name: &'static str,
        value: &T,
    ) -> Result<(), DigestError> {
        self.digest.kind(KIND_NEWTYPE_STRUCT);
        self.digest.bytes(name.as_bytes());
        value.serialize(self)
    }
    fn serialize_newtype_variant<T: ?Sized + Serialize>(
        self,
        _name: &'static str,
        _index: u32,
        variant: &'static str,
        value: &T,
    ) -> Result<(), DigestError> {
        self.digest.kind(KIND_NEWTYPE_VARIANT);
        self.digest.bytes(variant.as_bytes());
        value.serialize(self)
    }
    fn serialize_seq(self, _len: Option<usize>) -> Result<Self, DigestError> {
        self.digest.kind(KIND_SEQ);
        Ok(self)
    }
    fn serialize_tuple(self, _len: usize) -> Result<Self, DigestError> {
        self.digest.kind(KIND_TUPLE);
        Ok(self)
    }
    fn serialize_tuple_struct(self, name: &'static str, _len: usize) -> Result<Self, DigestError> {
        self.digest.kind(KIND_TUPLE_STRUCT);
        self.digest.bytes(name.as_bytes());
        Ok(self)
    }
    fn serialize_tuple_variant(
        self,
        _name: &'static str,
        _index: u32,
        variant: &'static str,
        _len: usize,
    ) -> Result<Self, DigestError> {
        self.digest.kind(KIND_TUPLE_VARIANT);
        self.digest.bytes(variant.as_bytes());
        Ok(self)
    }
    fn serialize_map(self, _len: Option<usize>) -> Result<Self, DigestError> {
        self.digest.kind(KIND_MAP);
        Ok(self)
    }
    fn serialize_struct(self, name: &'static str, _len: usize) -> Result<Self, DigestError> {
        self.digest.kind(KIND_STRUCT);
        self.digest.bytes(name.as_bytes());
        Ok(self)
    }
    fn serialize_struct_variant(
        self,
        _name: &'static str,
        _index: u32,
        variant: &'static str,
        _len: usize,
    ) -> Result<Self, DigestError> {
        self.digest.kind(KIND_STRUCT_VARIANT);
        self.digest.bytes(variant.as_bytes());
        Ok(self)
    }
}

impl SerializeSeq for DigestSerializer<'_> {
    type Ok = ();
    type Error = DigestError;

    fn serialize_element<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), DigestError> {
        value.serialize(DigestSerializer {
            digest: &mut *self.digest,
        })
    }

    fn end(self) -> Result<(), DigestError> {
        self.digest.kind(KIND_SEQ_END);
        Ok(())
    }
}

impl SerializeTuple for DigestSerializer<'_> {
    type Ok = ();
    type Error = DigestError;

    fn serialize_element<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), DigestError> {
        value.serialize(DigestSerializer {
            digest: &mut *self.digest,
        })
    }

    fn end(self) -> Result<(), DigestError> {
        self.digest.kind(KIND_TUPLE_END);
        Ok(())
    }
}

impl SerializeTupleStruct for DigestSerializer<'_> {
    type Ok = ();
    type Error = DigestError;

    fn serialize_field<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), DigestError> {
        value.serialize(DigestSerializer {
            digest: &mut *self.digest,
        })
    }

    fn end(self) -> Result<(), DigestError> {
        self.digest.kind(KIND_TUPLE_END);
        Ok(())
    }
}

impl SerializeTupleVariant for DigestSerializer<'_> {
    type Ok = ();
    type Error = DigestError;

    fn serialize_field<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), DigestError> {
        value.serialize(DigestSerializer {
            digest: &mut *self.digest,
        })
    }

    fn end(self) -> Result<(), DigestError> {
        self.digest.kind(KIND_TUPLE_END);
        Ok(())
    }
}

impl SerializeMap for DigestSerializer<'_> {
    type Ok = ();
    type Error = DigestError;

    fn serialize_key<T: ?Sized + Serialize>(&mut self, key: &T) -> Result<(), DigestError> {
        key.serialize(DigestSerializer {
            digest: &mut *self.digest,
        })
    }

    fn serialize_value<T: ?Sized + Serialize>(&mut self, value: &T) -> Result<(), DigestError> {
        value.serialize(DigestSerializer {
            digest: &mut *self.digest,
        })
    }

    fn end(self) -> Result<(), DigestError> {
        self.digest.kind(KIND_MAP_END);
        Ok(())
    }
}

impl SerializeStruct for DigestSerializer<'_> {
    type Ok = ();
    type Error = DigestError;

    fn serialize_field<T: ?Sized + Serialize>(
        &mut self,
        key: &'static str,
        value: &T,
    ) -> Result<(), DigestError> {
        self.digest.bytes(key.as_bytes());
        value.serialize(DigestSerializer {
            digest: &mut *self.digest,
        })
    }

    fn end(self) -> Result<(), DigestError> {
        self.digest.kind(KIND_STRUCT_END);
        Ok(())
    }
}

impl SerializeStructVariant for DigestSerializer<'_> {
    type Ok = ();
    type Error = DigestError;

    fn serialize_field<T: ?Sized + Serialize>(
        &mut self,
        key: &'static str,
        value: &T,
    ) -> Result<(), DigestError> {
        self.digest.bytes(key.as_bytes());
        value.serialize(DigestSerializer {
            digest: &mut *self.digest,
        })
    }

    fn end(self) -> Result<(), DigestError> {
        self.digest.kind(KIND_STRUCT_END);
        Ok(())
    }
}

/// One node's cached fingerprint: the exact [`node_key`] plus the content
/// digest that produced it.
struct NodeFingerprint {
    content: u128,
    key: Key,
}

/// Retained per-node fingerprints (`node id -> digest + key`). Each entry costs
/// roughly 60 bytes plus the id, so outsized documents skip the memo and keep
/// the uncached behaviour rather than growing host memory without a bound.
const MAX_NODE_FINGERPRINTS: usize = 65_536;

/// Influence rectangle per node: where edits to this node can change pixels.
/// Starts at the compiled working rect; see the module docs for the mask and
/// backdrop widening rules.
fn influence_rects(scene: &GpuScene) -> BTreeMap<&str, Rect> {
    let mut rects: BTreeMap<&str, Rect> = scene
        .nodes
        .iter()
        .map(|(id, node)| (id.as_str(), node.rect))
        .collect();
    // Masks consume their group's content: editing the mask changes the
    // group output across the whole consumer rect.
    for node in scene.nodes.values() {
        if let Some(mask) = &node.mask_id
            && let Some(consumer) = rects.get_mut(mask.as_str())
        {
            *consumer = consumer.union(node.rect);
        }
    }
    // Backdrop samplers read their capture region and emit across their own
    // rect, so content overlapping a capture inherits the sampler's rect.
    let samplers: Vec<(&str, Rect)> = scene
        .nodes
        .iter()
        .filter(|(_, n)| futureox_design_kernel::scene::selected_backdrop(&n.effects).is_some())
        .map(|(id, n)| (id.as_str(), capture_rect(n)))
        .collect();
    if !samplers.is_empty() {
        for (id, node) in &scene.nodes {
            for (sampler_id, capture) in &samplers {
                if *sampler_id != id.as_str()
                    && !node.rect.intersect(*capture).empty()
                    && let Some(rect) = rects.get_mut(id.as_str())
                    && let Some(sampler) = scene.nodes.get(*sampler_id)
                {
                    *rect = rect.union(sampler.rect);
                }
            }
        }
    }
    rects
}

/// Nodes influencing a device rect, sorted for deterministic hashing.
fn influencers<'a>(influence: &BTreeMap<&'a str, Rect>, rect: Rect) -> Vec<&'a str> {
    influence
        .iter()
        .filter(|(_, r)| !r.intersect(rect).empty())
        .map(|(id, _)| *id)
        .collect()
}

fn tile_key(
    global: &Key,
    influence: &BTreeMap<&str, Rect>,
    node_keys: &BTreeMap<&str, Key>,
    tile: Tile,
) -> Key {
    let mut hasher = Sha256::new();
    hasher.update(b"tile-v1");
    hasher.update(global);
    hasher.update(tile.col.to_le_bytes());
    hasher.update(tile.row.to_le_bytes());
    hasher.update(tile.rect.w.to_le_bytes());
    hasher.update(tile.rect.h.to_le_bytes());
    for id in influencers(influence, tile.rect) {
        hasher.update(id.as_bytes());
        if let Some(key) = node_keys.get(id) {
            hasher.update(key);
        }
    }
    hasher.finalize().into()
}

/// Split a presented full-frame buffer into per-tile cache entries.
fn split_frame(
    tiles: &[Tile],
    keys: &HashMap<(i32, i32), Key>,
    width: u32,
    rgba: &[u8],
    linear: Option<&[f32]>,
) -> HashMap<(i32, i32), CachedTile> {
    let mut entries = HashMap::with_capacity(tiles.len());
    for tile in tiles {
        let mut tile_rgba = Vec::with_capacity(tile.rect.pixels() * 4);
        let mut tile_linear = linear.map(|_| Vec::with_capacity(tile.rect.pixels() * 4));
        for row in 0..tile.rect.h as usize {
            let src = ((tile.rect.y as usize + row) * width as usize + tile.rect.x as usize) * 4;
            tile_rgba.extend_from_slice(&rgba[src..src + tile.rect.w as usize * 4]);
            if let (Some(values), Some(out)) = (linear, tile_linear.as_mut()) {
                out.extend_from_slice(&values[src..src + tile.rect.w as usize * 4]);
            }
        }
        entries.insert(
            (tile.col, tile.row),
            CachedTile {
                key: *keys
                    .get(&(tile.col, tile.row))
                    .expect("key computed for every tile"),
                rgba: tile_rgba,
                linear: tile_linear,
            },
        );
    }
    entries
}

fn needs_partitioned_crops(scene: &GpuScene, profile: RasterProfile) -> bool {
    profile == RasterProfile::Analytic
        && scene.color_management.is_none()
        && scene.float_compositing
        && !scene.software_raster
        && !scene.integrated_blur
        && !scene.coherent_samples
        && !scene.backdrop_samples
        && scene.version == 7
        && scene.presentation.is_none()
        && scene.resolve.is_none()
        && scene.nodes.len() <= MAX_SCENE_NODES
        && scene.curves.len() > MAX_SCENE_CURVE_WORDS
}

#[derive(Clone, Copy)]
struct BackdropRead {
    capture: Rect,
    reach: i32,
}

fn pointwise_shadow_source(node: &GpuNode) -> bool {
    node.children.is_empty()
        && !node.passthrough
        && !node.mask
        && node.mask_id.is_none()
        && node.blend == "normal"
        && node.effects.iter().all(|effect| !effect.visible)
        && node.strokes.is_empty()
        && node.fills.iter().all(|fill| !fill.visible || fill.kind == "solid")
}

fn partition_backdrop_reads(scene: &GpuScene) -> Result<Vec<BackdropRead>, String> {
    if scene.dense_paint.is_some() {
        return Err(SCENE_WORK_BUDGET_ERROR.into());
    }
    let mut pending: Vec<_> = scene.roots.iter().rev().collect();
    let mut visited = HashSet::new();
    let mut reads = Vec::new();
    while let Some(id) = pending.pop() {
        let Some(node) = scene.nodes.get(id) else {
            continue;
        };
        if !visited.insert(id) {
            return Err(SCENE_WORK_BUDGET_ERROR.into());
        }
        pending.extend(node.children.iter().rev());
        let backdrop = selected_backdrop(&node.effects);
        if node.sketch_layer_gaussian.is_some()
            || node.gaussian_region.is_some()
            || node.wide_image_gaussian.is_some()
            || node.source_filter_field.is_some()
            || node.capture_replay.is_some()
            || node.texture_replay.is_some()
        {
            return Err(SCENE_WORK_BUDGET_ERROR.into());
        }
        for effect in node.effects.iter().filter(|effect| effect.visible) {
            if backdrop.is_some_and(|selected| std::ptr::eq(selected, effect)) {
                continue;
            }
            // Ordinary crops already guard these finite foreground filters.
            // A shadow on outlined text also uses that guard: its immediate
            // solid glyph children only contribute alpha at the same pixel.
            let guarded_source = node.children.is_empty()
                || (effect.kind == "shadow"
                    && node.mask_id.is_none()
                    && node.children.iter().all(|id| {
                        scene.nodes.get(id).is_some_and(pointwise_shadow_source)
                    }));
            if !matches!(effect.kind.as_str(), "gaussian-blur" | "shadow")
                || !guarded_source
                || backdrop.is_some()
                || node.passthrough
                || effect.gradient_blur.is_some()
                || effect.color_controls.is_some()
                || effect.spread != 0.
            {
                return Err(SCENE_WORK_BUDGET_ERROR.into());
            }
        }
        let Some(effect) = backdrop else {
            continue;
        };
        // The scalar compositor captures a direct Sketch backdrop before
        // the node's fills. Rotated, progressive and other optical reads
        // need their own dependency proof before using this path.
        if !effect.sketch_backdrop
            || effect.kind != "background-blur"
            || effect.gradient_blur.is_some()
            || node.rotated_backdrop_bounds.is_some()
            || !node.children.is_empty()
        {
            return Err(SCENE_WORK_BUDGET_ERROR.into());
        }
        let [x, y, w, h] = node.backdrop_box;
        if w <= 0. || h <= 0. || !node.backdrop_box.iter().all(|value| value.is_finite())
            || !(x + w).is_finite() || !(y + h).is_finite()
        {
            return Err(SCENE_WORK_BUDGET_ERROR.into());
        }
        let capture = Rect::from_points([Point::new(x, y), Point::new(x + w, y + h)].into_iter());
        let radii = futureox_design_kernel::effects::gaussian_box_radii(
            effect.sketch_backdrop_sigma(node.matrix.max_scale()),
        )?;
        // The box passes read successive neighbours. The two extra device
        // pixels retain the fractional capture/output sample neighbours.
        reads.push(BackdropRead { capture, reach: radii.into_iter().sum::<u32>() as i32 + 2 });
    }
    if reads.len() != scene.nodes.values().filter(|n| selected_backdrop(&n.effects).is_some()).count() {
        return Err(SCENE_WORK_BUDGET_ERROR.into());
    }
    Ok(reads)
}

fn required_partition_crop(output: Rect, frame: Rect, reads: &[BackdropRead]) -> Rect {
    // A lens reads what was drawn before it. Add its true input to the
    // viewport so earlier foreground filters compute those pixels too.
    // Earlier lenses see the new demand, without charging this lens twice.
    let mut demand = output;
    for read in reads.iter().rev() {
        let affected = demand.intersect(read.capture.expand(2));
        if !affected.empty() {
            demand = demand.union(affected.expand(read.reach).intersect(read.capture));
        }
    }
    demand.intersect(frame)
}

fn compile_partition_crop(
    engine: &mut Engine,
    options: &RenderOptions,
    viewport: Rect,
    prepare: Option<Rect>,
) -> Result<GpuScene, String> {
    let tile_limit = TILE_SIZE as u32 + 2;
    if viewport.w <= tile_limit && viewport.h <= tile_limit {
        return engine.compile_gpu_region(options, viewport, prepare);
    }
    // The existing native capture envelope keeps the global camera and
    // version-8 output rect. Its kernel viewport bound and the compositor's
    // per-scene, surface and remaining command limits still apply.
    let mut request = serde_json::to_value(options).map_err(|error| error.to_string())?;
    request["captureViewport"] = serde_json::json!(viewport);
    if let Some(prepare) = prepare {
        request["prepareViewport"] = serde_json::json!(prepare);
    }
    engine.compile_gpu_request(&request.to_string())
}

#[derive(Default)]
struct FrameTotals {
    remaining_commands: Option<usize>,
    draw_calls: usize,
    submissions: usize,
    peak_bytes: u64,
    encode_ms: f64,
    readback_ms: f64,
}

impl TileCache {
    pub fn new() -> Self {
        TileCache {
            entries: HashMap::new(),
            global_key: None,
            fingerprints: HashMap::new(),
            stats: TileCacheStats::default(),
        }
    }

    /// Per-node fingerprints, re-hashing only the nodes whose content changed.
    ///
    /// The memo is content-addressed, so it survives [`TileCache::clear`] and
    /// global-key changes: a pan or zoom recompiles every node with different
    /// device coordinates and therefore honestly misses, but an edit to one
    /// node no longer re-serializes the other ten thousand.
    fn node_keys<'s>(&mut self, scene: &'s GpuScene) -> Result<BTreeMap<&'s str, Key>, String> {
        let memoize = scene.nodes.len() <= MAX_NODE_FINGERPRINTS;
        if memoize && self.fingerprints.len() > MAX_NODE_FINGERPRINTS {
            self.fingerprints.clear();
        }
        let mut keys = BTreeMap::new();
        for (id, node) in &scene.nodes {
            let content = node_content_digest(scene, node);
            let key = match content {
                Some(content) => match self.fingerprints.get(id) {
                    Some(memo) if memo.content == content => memo.key,
                    _ => {
                        let key = node_key(scene, node)?;
                        if memoize {
                            self.fingerprints
                                .insert(id.clone(), NodeFingerprint { content, key });
                        }
                        key
                    }
                },
                // A command type the digest cannot visit keeps the old cost.
                None => node_key(scene, node)?,
            };
            keys.insert(id.as_str(), key);
        }
        Ok(keys)
    }

    /// Drop all cached tiles (for example when the GPU device is lost).
    pub fn clear(&mut self) {
        self.entries.clear();
        self.global_key = None;
    }

    /// Rebuild one frame's fingerprints without composing any pixels.
    ///
    /// Diagnostics and the key stress benchmark use this to isolate
    /// fingerprint cost from GPU work. It walks the same
    /// [`global_key`]/[`node_key`]/[`tile_key`] primitives as
    /// [`TileCache::render`] and maintains the same cache invalidation, then
    /// returns before any composition; `stats` is reset per call.
    pub fn fingerprint_only(
        &mut self,
        scene: &GpuScene,
        options: &RenderOptions,
    ) -> Result<(), String> {
        self.stats = TileCacheStats::default();
        let tiles = tiles_for(options.width, options.height);
        if tiles.is_empty() || tiles.len() > MAX_CACHE_TILES {
            return Err("Viewport tile count outside cache budget".into());
        }
        self.stats.tiles_total = tiles.len();
        let partitioned = needs_partitioned_crops(scene, options.raster_profile);
        let key_started = Instant::now();
        let mut global = global_key(scene)?;
        let fingerprint_started = Instant::now();
        let node_keys = self.node_keys(scene)?;
        self.stats.fingerprint_ms = fingerprint_started.elapsed().as_secs_f64() * 1000.;
        if partitioned {
            let mut whole = Sha256::new();
            whole.update(global);
            for key in node_keys.values() {
                whole.update(key);
            }
            global = whole.finalize().into();
        }
        if self.global_key != Some((global, partitioned)) {
            self.entries.clear();
            self.global_key = Some((global, partitioned));
        }
        let influence = influence_rects(scene);
        let keyed: Vec<(Tile, Key)> = tiles
            .iter()
            .map(|tile| (*tile, tile_key(&global, &influence, &node_keys, *tile)))
            .collect();
        self.stats.key_ms = key_started.elapsed().as_secs_f64() * 1000.;
        self.stats.tiles_cached = keyed
            .iter()
            .filter(|(tile, key)| {
                self.entries
                    .get(&(tile.col, tile.row))
                    .is_some_and(|entry| entry.key == *key)
            })
            .count();
        self.stats.tiles_rendered = tiles.len() - self.stats.tiles_cached;
        Ok(())
    }

    /// Render `options` through the tile cache. On any condition this module
    /// cannot serve exactly — pixel preview, presentation crops, oversized
    /// viewports — returns `Err` and the caller must run the ordinary
    /// full-frame [`NativeGpu::render`].
    pub fn render(
        &mut self,
        gpu: &mut NativeGpu,
        engine: &mut Engine,
        options: &RenderOptions,
    ) -> Result<RenderedFrame, String> {
        self.render_with_scene(gpu, engine, options, None)
    }

    /// Partition only an oversized analytic SDR scene. Serve callers already
    /// compiled this scene and keep their ordinary render path when it fits.
    pub fn render_oversized_scene(
        &mut self,
        gpu: &mut NativeGpu,
        engine: &mut Engine,
        options: &RenderOptions,
        scene: &GpuScene,
    ) -> Result<Option<RenderedFrame>, String> {
        if !needs_partitioned_crops(scene, options.raster_profile) {
            self.clear();
            self.stats = TileCacheStats::default();
            return Ok(None);
        }
        self.render_with_scene(gpu, engine, options, Some(scene)).map(Some)
    }

    fn render_with_scene(
        &mut self,
        gpu: &mut NativeGpu,
        engine: &mut Engine,
        options: &RenderOptions,
        prepared: Option<&GpuScene>,
    ) -> Result<RenderedFrame, String> {
        let started = Instant::now();
        self.stats = TileCacheStats::default();
        if options.pixel_preview.is_some() {
            return Err("Pixel preview resamples a presentation frame".into());
        }
        let tiles = tiles_for(options.width, options.height);
        if tiles.is_empty() || tiles.len() > MAX_CACHE_TILES {
            return Err("Viewport tile count outside cache budget".into());
        }
        self.stats.tiles_total = tiles.len();

        let compile_started = Instant::now();
        let compiled;
        let scene = if let Some(scene) = prepared {
            scene
        } else {
            compiled = engine.compile_gpu(options)?;
            &compiled
        };
        if scene.presentation.is_some() || scene.resolve.is_some() {
            return Err(
                "Scene presents a resampled crop; tile cache needs a direct viewport".into(),
            );
        }
        let partitioned = needs_partitioned_crops(scene, options.raster_profile);
        self.stats.compile_ms += compile_started.elapsed().as_secs_f64() * 1000.;
        let key_started = Instant::now();
        let mut global = global_key(scene)?;
        let fingerprint_started = Instant::now();
        let node_keys = self.node_keys(scene)?;
        self.stats.fingerprint_ms = fingerprint_started.elapsed().as_secs_f64() * 1000.;

        if partitioned {
            // Compound backdrop dependencies can extend beyond the usual
            // one-hop influence keys. A content change invalidates every
            // partitioned tile; an unchanged frame can replay them all.
            let mut whole = Sha256::new();
            whole.update(global);
            for key in node_keys.values() {
                whole.update(key);
            }
            global = whole.finalize().into();
        }
        if self.global_key != Some((global, partitioned)) {
            // Viewport, raster settings or the crop policy changed. No tile
            // retains a key across that change.
            self.entries.clear();
            self.global_key = Some((global, partitioned));
        }
        let influence = influence_rects(scene);
        let keyed: Vec<(Tile, Key)> = tiles
            .iter()
            .map(|tile| (*tile, tile_key(&global, &influence, &node_keys, *tile)))
            .collect();
        self.stats.key_ms = key_started.elapsed().as_secs_f64() * 1000.;

        let dirty: Vec<(Tile, Key)> = keyed
            .into_iter()
            .filter(|(tile, key)| {
                self.entries
                    .get(&(tile.col, tile.row))
                    .is_none_or(|entry| entry.key != *key)
            })
            .collect();
        self.stats.tiles_cached = tiles.len() - dirty.len();

        let full_frame = dirty.len() == tiles.len() && !partitioned;
        let mut totals = FrameTotals {
            // Each crop keeps ordinary native scene admission. The cold
            // partition shares the old full-frame command budget with its
            // subsequent edits.
            remaining_commands: partitioned.then_some(MAX_COMMANDS),
            ..Default::default()
        };
        let frame_rect = Rect::new(0, 0, options.width, options.height);
        let mut fresh: TileFrames = HashMap::new();

        let (rgba, linear) = if full_frame {
            // Cold or globally invalidated frame: one full composition also
            // seeds every cache slot; bytes equal the ordinary path because
            // they ARE the ordinary path.
            self.stats.full_frames += 1;
            self.stats.tiles_rendered = tiles.len();
            let raw = self.compose_and_read(gpu, scene, frame_rect, &mut totals)?;
            present_bytes(
                raw,
                scene.float_compositing,
                scene.color_management,
                scene.software_raster,
                false,
            )?
        } else {
            // Compose stale tiles through cropped command scenes, then
            // stitch them with the cached presented bytes.
            self.stats.tiles_rendered = dirty.len();
            let reads = if partitioned && !dirty.is_empty() {
                partition_backdrop_reads(scene)?
            } else {
                Vec::new()
            };
            let compile_region = |rect: Rect| {
                if partitioned {
                    required_partition_crop(rect, frame_rect, &reads)
                } else {
                    rect
                }
            };
            // One prepare guard shared by every dirty tile: the engine caches
            // the flattened-geometry phase per camera for this union.
            let prepare = (!dirty.is_empty()).then(|| {
                compile_region(dirty.iter().fold(dirty[0].0.rect, |acc, (tile, _)| acc.union(tile.rect)))
            });
            for (tile, _) in &dirty {
                let compile_started = Instant::now();
                let tile_scene = if partitioned {
                    compile_partition_crop(engine, options, compile_region(tile.rect), prepare)?
                } else {
                    engine.compile_gpu_region(options, tile.rect, prepare)?
                };
                self.stats.compile_ms += compile_started.elapsed().as_secs_f64() * 1000.;
                let raw = self.compose_and_read(gpu, &tile_scene, tile.rect, &mut totals)?;
                let presented = present_bytes(
                    raw,
                    tile_scene.float_compositing,
                    tile_scene.color_management,
                    tile_scene.software_raster,
                    false,
                )?;
                fresh.insert((tile.col, tile.row), presented);
            }
            let assembled = self.assemble(
                &tiles,
                options.width,
                options.height,
                &fresh,
                scene.color_management.is_some(),
            );
            // Persist the freshly presented bytes under their new keys so the
            // next frame can replay them.
            for (tile, key) in &dirty {
                if let Some((rgba, linear)) = fresh.remove(&(tile.col, tile.row)) {
                    self.entries.insert(
                        (tile.col, tile.row),
                        CachedTile {
                            key: *key,
                            rgba,
                            linear,
                        },
                    );
                }
            }
            assembled
        };

        if full_frame {
            let keys: HashMap<(i32, i32), Key> = dirty
                .iter()
                .map(|(tile, key)| ((tile.col, tile.row), *key))
                .collect();
            self.entries = split_frame(&tiles, &keys, options.width, &rgba, linear.as_deref());
        }
        self.stats.cache_bytes = self
            .entries
            .values()
            .map(|e| e.rgba.len() + e.linear.as_ref().map_or(0, |v| v.len() * 4))
            .sum();
        self.stats.render_ms = started.elapsed().as_secs_f64() * 1000.;
        Ok(RenderedFrame {
            width: options.width,
            height: options.height,
            rgba,
            linear,
            draw_calls: totals.draw_calls,
            submissions: totals.submissions,
            peak_texture_bytes: totals.peak_bytes,
            render_ms: started.elapsed().as_secs_f64() * 1000.,
            encode_ms: totals.encode_ms,
            readback_ms: totals.readback_ms,
        })
    }

    /// Compose a scene and read one absolute device rectangle out of it.
    fn compose_and_read(
        &mut self,
        gpu: &mut NativeGpu,
        scene: &GpuScene,
        region: Rect,
        totals: &mut FrameTotals,
    ) -> Result<Vec<u8>, String> {
        let render_started = Instant::now();
        let (mut frame, output, _, _) = match totals.remaining_commands {
            Some(remaining) => gpu.compose_with_command_limit(scene, remaining)?,
            None => gpu.compose(scene)?,
        };
        let encode_ms = render_started.elapsed().as_secs_f64() * 1000.;
        let wait_started = Instant::now();
        let raw = frame.read_surface_rect(output, region);
        let stats = frame.stats();
        drop(frame);
        let raw = raw?;
        gpu.check_public_errors()?;
        if let Some(remaining) = &mut totals.remaining_commands {
            *remaining -= stats.commands;
        }
        totals.draw_calls += stats.draw_calls;
        totals.submissions += stats.submissions;
        totals.peak_bytes = totals.peak_bytes.max(stats.peak_texture_bytes);
        totals.encode_ms += encode_ms;
        totals.readback_ms += wait_started.elapsed().as_secs_f64() * 1000.;
        Ok(raw)
    }

    /// Stitch cached and freshly presented tiles into frame buffers.
    fn assemble(
        &self,
        tiles: &[Tile],
        width: u32,
        height: u32,
        fresh: &TileFrames,
        managed: bool,
    ) -> (Vec<u8>, Option<Vec<f32>>) {
        let mut rgba = vec![0u8; width as usize * height as usize * 4];
        let mut linear = managed.then(|| vec![0f32; width as usize * height as usize * 4]);
        for tile in tiles {
            let address = (tile.col, tile.row);
            let (bytes, values) = match fresh.get(&address) {
                Some(presented) => (presented.0.as_slice(), presented.1.as_deref()),
                None => {
                    let entry = self
                        .entries
                        .get(&address)
                        .expect("tile either fresh or cached");
                    (entry.rgba.as_slice(), entry.linear.as_deref())
                }
            };
            for row in 0..tile.rect.h as usize {
                let src = row * tile.rect.w as usize * 4;
                let dst =
                    ((tile.rect.y as usize + row) * width as usize + tile.rect.x as usize) * 4;
                rgba[dst..dst + tile.rect.w as usize * 4]
                    .copy_from_slice(&bytes[src..src + tile.rect.w as usize * 4]);
                if let Some(out) = linear.as_mut() {
                    let values = values.expect("managed frames keep linear bytes per tile");
                    out[dst..dst + tile.rect.w as usize * 4]
                        .copy_from_slice(&values[src..src + tile.rect.w as usize * 4]);
                }
            }
        }
        (rgba, linear)
    }
}

impl Default for TileCache {
    fn default() -> Self {
        Self::new()
    }
}

/// Influence computation exposed for tests and diagnostics.
pub fn tile_influence(scene: &GpuScene, tile: Rect) -> Vec<String> {
    let influence = influence_rects(scene);
    influencers(&influence, tile)
        .into_iter()
        .map(str::to_owned)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn scene() -> GpuScene {
        let mut engine = Engine::new();
        engine
            .load_document(&json!({
                "schemaVersion": 1, "id": "cache-test", "name": "cache-test",
                "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["a", "b"]}],
                "nodes": {
                    "a": {"id": "a", "kind": "rectangle", "width": 8, "height": 8,
                        "fills": [{"kind": "solid", "color": "#ff0000"}]},
                    "b": {"id": "b", "kind": "rectangle", "width": 8, "height": 8,
                        "fills": [{"kind": "solid", "color": "#0000ff"}]}
                }
            }).to_string())
            .unwrap();
        let options = serde_json::from_value(json!({
            "pageId": "p", "width": 16, "height": 16,
            "view": {"x": 0, "y": 0, "zoom": 1}, "rasterProfile": "figmaSubpixel"
        }))
        .unwrap();
        engine.compile_gpu(&options).unwrap()
    }

    #[test]
    fn cold_partition_requires_an_oversized_analytic_sdr_curve_buffer() {
        let mut scene = scene();
        scene.float_compositing = true;
        scene.integrated_blur = false;
        scene.coherent_samples = false;
        scene.backdrop_samples = false;
        scene.curves.resize(MAX_SCENE_CURVE_WORDS, 0.);
        assert!(!needs_partitioned_crops(&scene, RasterProfile::Analytic));
        scene.curves.extend([0.; 4]);
        assert!(needs_partitioned_crops(&scene, RasterProfile::Analytic));
        assert!(!needs_partitioned_crops(&scene, RasterProfile::FigmaSubpixel));
        scene.float_compositing = false;
        assert!(!needs_partitioned_crops(&scene, RasterProfile::Analytic));
        scene.float_compositing = true;
        scene.color_management = Some(Default::default());
        assert!(!needs_partitioned_crops(&scene, RasterProfile::Analytic));
    }

    #[test]
    fn partition_crop_walks_touched_backdrops_back_to_front() {
        let frame = Rect::new(0, 0, 256, 64);
        let output = Rect::new(54, 10, 10, 10);
        let reads = [
            BackdropRead { capture: Rect::new(8, 6, 36, 28), reach: 20 },
            BackdropRead { capture: Rect::new(30, 6, 72, 28), reach: 16 },
            BackdropRead { capture: Rect::new(152, 0, 80, 64), reach: 30 },
        ];
        // The second backdrop reaches into the first. The unrelated third
        // capture leaves the crop unchanged.
        assert_eq!(
            required_partition_crop(output, frame, &reads),
            Rect::new(18, 6, 62, 28)
        );
    }

    #[test]
    fn partition_guard_allows_shadows_on_pointwise_children() {
        let mut scene = scene();
        scene.roots.retain(|id| id == "a");
        let parent = scene.nodes.get_mut("a").unwrap();
        parent.children.push("b".into());
        parent.effects.push(
            serde_json::from_value(json!({"kind": "shadow", "radius": 15, "color": "#000000"})).unwrap(),
        );
        assert!(partition_backdrop_reads(&scene).is_ok());

        scene.nodes.get_mut("b").unwrap().effects.push(
            serde_json::from_value(json!({"kind": "gaussian-blur", "radius": 4, "color": "#000000"})).unwrap(),
        );
        assert_eq!(
            partition_backdrop_reads(&scene).err().as_deref(),
            Some(SCENE_WORK_BUDGET_ERROR),
        );
    }

    #[test]
    fn global_key_tracks_root_painter_order() {
        let mut scene = scene();
        let before = global_key(&scene).unwrap();
        // Change only order: no incidental curve-buffer repacking can hide
        // an omitted painter-order dependency in this regression.
        scene.roots.swap(0, 1);
        assert_ne!(before, global_key(&scene).unwrap());
    }

    #[test]
    fn global_key_tracks_checkerboard_presence_and_size() {
        let mut scene = scene();
        scene.checkerboard = false;
        let plain = global_key(&scene).unwrap();
        scene.checkerboard = true;
        let checkerboard = global_key(&scene).unwrap();
        assert_ne!(plain, checkerboard);
        scene.checkerboard_size += 1;
        assert_ne!(checkerboard, global_key(&scene).unwrap());
    }

    #[test]
    fn curve_slice_uses_vec4_addresses_and_checks_bounds() {
        let mut scene = scene();
        scene.curves = (0..20).map(|i| i as f32).collect();
        assert_eq!(curve_slice(&scene, 1, 2), &scene.curves[4..12]);
        assert!(curve_slice(&scene, 4, 2).is_empty());
        assert!(curve_slice(&scene, u32::MAX, u32::MAX).is_empty());
    }

    #[test]
    fn legacy_analytic_hash_includes_all_four_vec4s_per_segment() {
        let mut scene = scene();
        scene.curves = (0..20).map(|i| i as f32).collect();
        let node = scene.nodes.get_mut("a").unwrap();
        node.fill.area = None;
        node.fill.analytic = Some(futureox_design_kernel::gpu::AnalyticPath {
            first: 1, count: 1, bands: None,
        });
        let expected: Vec<u8> = scene.curves[4..20]
            .iter().flat_map(|value| value.to_bits().to_le_bytes()).collect();
        assert_eq!(curves_bits(&scene, &scene.nodes["a"]), expected);
    }

    #[test]
    fn incremental_fingerprints_match_full_recompute_across_edits() {
        let first = scene();
        let mut cache = TileCache::new();
        let before = cache.node_keys(&first).unwrap();
        for (id, node) in &first.nodes {
            assert_eq!(before[id.as_str()], node_key(&first, node).unwrap(), "{id}");
        }

        // Recompile with one paint edit and one geometry edit. The memo must
        // report exactly the key a full serialization would, for every node.
        let mut second = scene();
        second.nodes.get_mut("a").unwrap().opacity = 0.5;
        second.nodes.get_mut("b").unwrap().rect = Rect::new(1, 2, 3, 4);
        let after = cache.node_keys(&second).unwrap();
        for (id, node) in &second.nodes {
            assert_eq!(after[id.as_str()], node_key(&second, node).unwrap(), "{id}");
        }
        assert_ne!(after["a"], before["a"]);
        assert_ne!(after["b"], before["b"]);

        // Returning to the authored content returns the authored key.
        let third = scene();
        let restored = cache.node_keys(&third).unwrap();
        assert_eq!(restored["a"], before["a"]);
        assert_eq!(restored["b"], before["b"]);
    }

    #[test]
    fn incremental_fingerprint_tracks_referenced_curve_words() {
        let mut scene = scene();
        scene.curves = (0..20).map(|i| i as f32).collect();
        scene.nodes.get_mut("a").unwrap().fill.area =
            Some(futureox_design_kernel::gpu::AreaPath {
                first: 0,
                count: 2,
                fingerprint: None,
            });
        let mut cache = TileCache::new();
        let before = {
            let keys = cache.node_keys(&scene).unwrap();
            keys["a"]
        };
        assert_eq!(before, node_key(&scene, &scene.nodes["a"]).unwrap());
        // Same indices, different shared-buffer words: indices alone alias.
        scene.curves[1] = 99.;
        let after = {
            let keys = cache.node_keys(&scene).unwrap();
            keys["a"]
        };
        assert_eq!(after, node_key(&scene, &scene.nodes["a"]).unwrap());
        assert_ne!(before, after);
    }

    #[test]
    fn content_digest_tracks_serialized_command_fields() {
        let scene = scene();
        let base = scene.nodes["a"].clone();
        let reference = node_content_digest(&scene, &base).unwrap();
        assert_eq!(reference, node_content_digest(&scene, &base.clone()).unwrap());

        let mut variants: Vec<GpuNode> = Vec::new();
        let mut variant = base.clone();
        variant.opacity = 0.25;
        variants.push(variant);
        let mut variant = base.clone();
        variant.rect = Rect::new(1, 2, 3, 4);
        variants.push(variant);
        let mut variant = base.clone();
        variant.matrix.0[4] = 3.;
        variants.push(variant);
        let mut variant = base.clone();
        variant.opaque_coverage = !variant.opaque_coverage;
        variants.push(variant);
        let mut variant = base.clone();
        variant.backdrop_box[2] += 1.;
        variants.push(variant);
        let mut variant = base.clone();
        variant.mask = !variant.mask;
        variants.push(variant);
        let mut variant = base.clone();
        variant.blend = "multiply".into();
        variants.push(variant);
        let mut variant = base.clone();
        variant.children.push("b".into());
        variants.push(variant);
        let mut variant = base.clone();
        variant.fills.push(base.fills[0].clone());
        variants.push(variant);
        let mut variant = base.clone();
        variant.effects.push(
            serde_json::from_value(json!({"kind": "shadow", "radius": 15, "color": "#000000"}))
                .unwrap(),
        );
        variants.push(variant);
        for (index, variant) in variants.iter().enumerate() {
            assert_ne!(
                node_content_digest(&scene, variant).unwrap(),
                reference,
                "variant {index} kept the digest"
            );
        }
    }

    #[test]
    fn managed_all_hit_frame_preserves_cached_linear_values() {
        let mut cache = TileCache::new();
        let values = vec![2., -0.25, 0.5, 1.];
        cache.entries.insert((0, 0), CachedTile {
            key: [0; 32], rgba: vec![255, 0, 128, 255], linear: Some(values.clone()),
        });
        let (rgba, linear) = cache.assemble(&tiles_for(1, 1), 1, 1, &HashMap::new(), true);
        assert_eq!(rgba, [255, 0, 128, 255]);
        assert_eq!(linear, Some(values));
    }

    #[test]
    fn unmanaged_all_hit_frame_does_not_invent_linear_output() {
        let mut cache = TileCache::new();
        cache.entries.insert((0, 0), CachedTile {
            key: [0; 32], rgba: vec![1, 2, 3, 4], linear: None,
        });
        let (rgba, linear) = cache.assemble(&tiles_for(1, 1), 1, 1, &HashMap::new(), false);
        assert_eq!(rgba, [1, 2, 3, 4]);
        assert!(linear.is_none());
    }
}
