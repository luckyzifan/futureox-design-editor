//! FRB1 responses carry raw pixels. Explicit legacy JSON uses Base64.
use crate::frame_shm::FrameShm;
#[cfg(test)]
use base64::Engine as _;
use futureox_design_foundation::error_codes::NATIVE_RENDER_TOO_LARGE;
use serde_json::{Value, json};
use std::io::Write;
pub const MAX_METADATA_BYTES: usize = 64 * 1024;
pub const MAX_RGBA_BYTES: usize = 48 * 1024 * 1024;
pub const MAX_REQUEST_BYTES: usize = 64 * 1024 * 1024;
const MAX_SAFE_ID: u64 = 9_007_199_254_740_991;
/// Host-owned hard ceiling for chunked document transport (matches DOCUMENT_BYTE_LIMIT = 512 MiB).
pub const MAX_CHUNKED_DOCUMENT_BYTES: usize = 512 * 1024 * 1024;
/// Maximum decoded byte length carried by a single `loadChunk` frame.
pub const MAX_LOAD_CHUNK_BYTES: usize = 32 * 1024 * 1024;
/// Maximum number of chunks allowed in one `loadChunk` transfer.
pub const MAX_LOAD_CHUNKS: usize = 1024;
const MAX_UPLOAD_ID_BYTES: usize = 64;
fn max_extra_font_bytes() -> usize {
    futureox_design_kernel::capacity::document_font_bytes_limit()
}

/// Result of accepting one bounded `loadChunk` command frame.
#[derive(Debug, PartialEq, Eq)]
pub enum ChunkedLoadOutcome {
    Accepted {
        upload_id: String,
        index: usize,
        received_bytes: usize,
    },
    Completed {
        document: String,
        extra_font: Option<Vec<u8>>,
    },
}

struct ActiveChunkedLoad {
    upload_id: String,
    total_chunks: usize,
    total_bytes: usize,
    next_index: usize,
    buffer: Vec<u8>,
}

/// Fail-closed, single-upload assembler for chunked native-render document loads.
/// Every frame stays <= MAX_REQUEST_BYTES (64 MiB), while the assembled document
/// may reach the session's host-owned byte limit (up to 512 MiB). Any protocol
/// error drops partial state immediately.
pub struct ChunkedLoadAssembler {
    max_document_bytes: usize,
    active: Option<ActiveChunkedLoad>,
}

impl ChunkedLoadAssembler {
    pub fn new(max_document_bytes: usize) -> Self {
        Self {
            max_document_bytes: max_document_bytes.clamp(1, MAX_CHUNKED_DOCUMENT_BYTES),
            active: None,
        }
    }

    pub fn max_document_bytes(&self) -> usize {
        self.max_document_bytes
    }

    pub fn is_active(&self) -> bool {
        self.active.is_some()
    }

    pub fn clear(&mut self) {
        self.active = None;
    }

    pub fn accept(&mut self, message: &Value) -> Result<ChunkedLoadOutcome, String> {
        let result = self.accept_inner(message);
        if result.is_err() {
            self.clear();
        }
        result
    }

    fn accept_inner(&mut self, message: &Value) -> Result<ChunkedLoadOutcome, String> {
        let upload_id = message
            .get("uploadId")
            .and_then(Value::as_str)
            .ok_or("Chunked load requires uploadId")?;
        if upload_id.is_empty()
            || upload_id.len() > MAX_UPLOAD_ID_BYTES
            || !upload_id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
        {
            return Err("Invalid chunked load uploadId".into());
        }
        let index = message
            .get("index")
            .and_then(Value::as_u64)
            .and_then(|v| usize::try_from(v).ok())
            .ok_or("Chunked load requires integer index")?;
        let total_chunks = message
            .get("totalChunks")
            .and_then(Value::as_u64)
            .and_then(|v| usize::try_from(v).ok())
            .ok_or("Chunked load requires integer totalChunks")?;
        if total_chunks == 0 || total_chunks > MAX_LOAD_CHUNKS {
            return Err("Invalid chunked load totalChunks".into());
        }
        if index >= total_chunks {
            return Err("Chunked load index out of bounds".into());
        }
        let total_bytes = message
            .get("totalBytes")
            .and_then(Value::as_u64)
            .and_then(|v| usize::try_from(v).ok())
            .ok_or("Chunked load requires integer totalBytes")?;
        if total_bytes == 0 || total_bytes > self.max_document_bytes {
            return Err(format!(
                "{NATIVE_RENDER_TOO_LARGE}: chunked document totalBytes exceeds {} byte limit",
                self.max_document_bytes
            ));
        }
        let chunk_b64 = message
            .get("chunk")
            .and_then(Value::as_str)
            .ok_or("Chunked load requires base64 chunk")?;
        let max_b64 = MAX_LOAD_CHUNK_BYTES.div_ceil(3) * 4;
        if chunk_b64.is_empty() || chunk_b64.len() > max_b64 {
            return Err("Chunked load chunk exceeds per-frame chunk limit".into());
        }
        let chunk_bytes = chunk_b64.as_bytes();
        if chunk_bytes.len() < 4 || chunk_bytes.len() % 4 != 0 {
            return Err("Invalid base64 in chunked load".into());
        }
        let pad = if chunk_bytes[chunk_bytes.len() - 1] == b'=' {
            if chunk_bytes[chunk_bytes.len() - 2] == b'=' { 2 } else { 1 }
        } else {
            0
        };
        let decoded_len = (chunk_bytes.len() / 4) * 3 - pad;
        if decoded_len == 0 || decoded_len > MAX_LOAD_CHUNK_BYTES {
            return Err("Decoded load chunk exceeds per-chunk byte limit".into());
        }
        let decode_into = |dst: &mut Vec<u8>, len: usize| -> Result<(), String> {
            // One validated decode appends directly into spare capacity; no
            // zero-fill pass and no second base64 scan.
            let written = futureox_design_kernel::native_accel::canonical_base64_decode_append(
                chunk_bytes, dst,
            );
            if written != Some(len) {
                return Err("Invalid base64 in chunked load".into());
            }
            Ok(())
        };

        let is_last = index + 1 == total_chunks;
        let extra_font = match message.get("font") {
            None | Some(Value::Null) => None,
            Some(Value::String(extra)) => {
                if !is_last {
                    return Err(
                        "Optional font payload is only allowed on the final load chunk".into(),
                    );
                }
                if extra.len() > max_extra_font_bytes().div_ceil(3) * 4 {
                    return Err("Extra font payload exceeds limit".into());
                }
                let bytes = if extra.is_empty() {
                    Vec::new()
                } else {
                    futureox_design_kernel::native_accel::canonical_base64_decode(extra.as_bytes())
                        .ok_or("Invalid extra font base64")?
                };
                if bytes.len() > max_extra_font_bytes() {
                    return Err("Extra font payload exceeds limit".into());
                }
                Some(bytes)
            }
            Some(_) => return Err("Invalid extra font field".into()),
        };

        if self.active.is_none() {
            if index != 0 {
                return Err("Chunked load sequence mismatch: expected index 0".into());
            }
            if decoded_len > total_bytes {
                return Err("Chunked load exceeded declared totalBytes".into());
            }
            if is_last {
                if decoded_len != total_bytes {
                    return Err("Chunked load totalBytes mismatch".into());
                }
                let mut decoded = Vec::new();
                decode_into(&mut decoded, decoded_len)?;
                let document = String::from_utf8(decoded)
                    .map_err(|_| "Chunked load document is not valid UTF-8".to_string())?;
                return Ok(ChunkedLoadOutcome::Completed {
                    document,
                    extra_font,
                });
            }
            let received_bytes = decoded_len;
            if received_bytes == total_bytes {
                return Err("Chunked load reached totalBytes before final chunk".into());
            }
            let mut decoded = Vec::new();
            decode_into(&mut decoded, decoded_len)?;
            self.active = Some(ActiveChunkedLoad {
                upload_id: upload_id.to_owned(),
                total_chunks,
                total_bytes,
                next_index: 1,
                buffer: decoded,
            });
            return Ok(ChunkedLoadOutcome::Accepted {
                upload_id: upload_id.to_owned(),
                index: 0,
                received_bytes,
            });
        }

        let state = self.active.as_mut().unwrap();
        if state.upload_id != upload_id
            || state.total_chunks != total_chunks
            || state.total_bytes != total_bytes
            || state.next_index != index
        {
            return Err("Chunked load sequence mismatch".into());
        }
        let next_len = state
            .buffer
            .len()
            .checked_add(decoded_len)
            .ok_or("Chunked load size overflow")?;
        if next_len > state.total_bytes {
            return Err("Chunked load exceeded declared totalBytes".into());
        }
        let old_len = state.buffer.len();
        state
            .buffer
            .try_reserve(decoded_len)
            .map_err(|_| "Chunked load allocation failed".to_string())?;
        if decode_into(&mut state.buffer, decoded_len).is_err() {
            state.buffer.truncate(old_len);
            return Err("Invalid base64 in chunked load".into());
        }
        state.next_index += 1;

        if !is_last {
            if state.buffer.len() >= state.total_bytes {
                return Err("Chunked load reached totalBytes before final chunk".into());
            }
            return Ok(ChunkedLoadOutcome::Accepted {
                upload_id: upload_id.to_owned(),
                index,
                received_bytes: state.buffer.len(),
            });
        }

        let finished = self.active.take().unwrap();
        if finished.buffer.len() != finished.total_bytes {
            return Err("Chunked load totalBytes mismatch".into());
        }
        let document = String::from_utf8(finished.buffer)
            .map_err(|_| "Chunked load document is not valid UTF-8".to_string())?;
        Ok(ChunkedLoadOutcome::Completed {
            document,
            extra_font,
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Protocol {
    Json,
    Frb1,
}
impl Protocol {
    pub fn parse(value: &str) -> Result<Self, String> {
        match value {
            "json" => Ok(Self::Json),
            "frb1" => Ok(Self::Frb1),
            _ => Err("Unknown native render protocol".into()),
        }
    }
}
#[derive(Clone, Debug)]
pub struct Correlation {
    pub session: String,
    pub id: u64,
}
impl Correlation {
    pub fn read(message: &Value, previous: Option<&Self>) -> Result<Self, String> {
        let session = message
            .get("session")
            .and_then(Value::as_str)
            .ok_or("Missing render session")?;
        let id = message
            .get("id")
            .and_then(Value::as_u64)
            .ok_or("Missing render request id")?;
        if session.is_empty()
            || session.len() > 64
            || !session
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
            || id == 0
            || id > MAX_SAFE_ID
        {
            return Err("Invalid render request identity".into());
        }
        if previous.is_some_and(|last| last.session != session || id <= last.id) {
            return Err("Native render request sequence mismatch".into());
        }
        Ok(Self {
            session: session.into(),
            id,
        })
    }
}
pub struct Reply {
    pub metadata: Value,
    pub rgba: Option<Vec<u8>>,
}
impl Reply {
    pub fn control(metadata: Value) -> Self {
        Self {
            metadata,
            rgba: None,
        }
    }
    pub fn error(message: impl Into<String>) -> Self {
        Self::control(json!({"type":"error", "message":message.into()}))
    }
}
const FRB1: &[u8; 4] = b"FRB1";
/// Frames carried by the opt-in slot: header plus metadata only.
pub const FRS1: &[u8; 4] = b"FRS1";
/// Correlated metadata plus the validated frame flag, built only after every
/// size check passed so a rejected reply writes neither slot nor stdout.
struct Envelope {
    metadata: Vec<u8>,
    frame: bool,
}

/// Check before rendering as well as before writing. A frame outside the
/// transport budget gets a correlated error without losing the session.
pub fn rgba_bytes(width: u64, height: u64) -> Result<usize, String> {
    width
        .checked_mul(height)
        .and_then(|pixels| pixels.checked_mul(4))
        .filter(|bytes| (1..=MAX_RGBA_BYTES as u64).contains(bytes))
        .map(|bytes| bytes as usize)
        .ok_or_else(|| "Invalid native render pixel size".into())
}

fn envelope(reply: &mut Reply, correlation: Option<&Correlation>) -> Result<Envelope, String> {
    let correlation = correlation.ok_or("Missing render response identity")?;
    reply.metadata["session"] = json!(correlation.session);
    reply.metadata["id"] = json!(correlation.id);
    let rgba = reply.rgba.as_deref().unwrap_or_default();
    let frame = reply.metadata.get("type").and_then(Value::as_str) == Some("frame");
    if frame {
        let width = reply
            .metadata
            .get("width")
            .and_then(Value::as_u64)
            .ok_or("Invalid frame width")?;
        let height = reply
            .metadata
            .get("height")
            .and_then(Value::as_u64)
            .ok_or("Invalid frame height")?;
        if rgba_bytes(width, height)? != rgba.len() {
            return Err("Invalid native render pixel size".into());
        }
        reply.metadata["encoding"] = json!("rgba8");
    } else if !rgba.is_empty() {
        return Err("Unexpected native render payload".into());
    }
    let metadata = serde_json::to_vec(&reply.metadata).map_err(|e| e.to_string())?;
    if metadata.is_empty() || metadata.len() > MAX_METADATA_BYTES {
        return Err("Native render metadata exceeds limit".into());
    }
    Ok(Envelope { metadata, frame })
}
/// Validate metadata before writing anything; write the raw pixels directly.
pub fn emit(
    out: &mut impl Write,
    protocol: Protocol,
    mut reply: Reply,
    correlation: Option<&Correlation>,
) -> Result<(), String> {
    if protocol == Protocol::Json {
        if let Some(rgba) = reply.rgba {
            reply.metadata["rgba"] =
                json!(futureox_design_kernel::native_accel::base64_encode(&rgba));
        }
        let line = serde_json::to_string(&reply.metadata).map_err(|e| e.to_string())?;
        return out
            .write_all(line.as_bytes())
            .and_then(|()| out.write_all(b"\n"))
            .and_then(|()| out.flush())
            .map_err(|e| e.to_string());
    }
    let envelope = envelope(&mut reply, correlation)?;
    let rgba = reply.rgba.as_deref().unwrap_or_default();
    write_framed(out, FRB1, &envelope.metadata, rgba)
}

fn write_framed(
    out: &mut impl Write,
    tag: &[u8; 4],
    metadata: &[u8],
    rgba: &[u8],
) -> Result<(), String> {
    let mut header = [0_u8; 12];
    header[..4].copy_from_slice(tag);
    header[4..8].copy_from_slice(&(metadata.len() as u32).to_le_bytes());
    // Both headers declare the full validated byte count. FRS1 pixels
    // are already in the shared slot and must not follow the metadata.
    header[8..12].copy_from_slice(&(rgba.len() as u32).to_le_bytes());
    let payload = if tag == FRS1 { &[] } else { rgba };
    out.write_all(&header)
        .and_then(|()| out.write_all(metadata))
        .and_then(|()| out.write_all(payload))
        .and_then(|()| out.flush())
        .map_err(|e| e.to_string())
}
/// `emit` plus the opt-in slot: a frame stores its pixels at offset 0 and only
/// then writes an FRS1 header (metadata length and pixel length) so the host
/// reads the slot after the authorising header arrives. Visibility comes from
/// the OS file cache, not an fsync. Control replies keep the FRB1 wire. `None`
/// is byte-identical to `emit`.
pub fn emit_with_shm(
    out: &mut impl Write,
    protocol: Protocol,
    mut reply: Reply,
    correlation: Option<&Correlation>,
    shm: Option<&mut FrameShm>,
) -> Result<(), String> {
    let Some(shm) = shm else {
        return emit(out, protocol, reply, correlation);
    };
    if protocol != Protocol::Frb1 {
        return Err("Frame shared memory requires the frb1 protocol".into());
    }
    // Every validation runs before the slot is touched.
    let envelope = envelope(&mut reply, correlation)?;
    let rgba = reply.rgba.as_deref().unwrap_or_default();
    if envelope.frame {
        // The Electron bridge keeps exactly one request pending, so the single
        // slot is never concurrent; the write completes before stdout.
        shm.write_frame(rgba)?;
    }
    let tag = if envelope.frame { FRS1 } else { FRB1 };
    write_framed(out, tag, &envelope.metadata, rgba)
}
#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> Reply {
        Reply {
            metadata: json!({"type":"frame","width":3,"height":2,"stats":{"render_ms":1.25,"label":"中文"}}),
            rgba: Some((0..24).map(|n| n * 7).collect()),
        }
    }
    fn scope() -> Correlation {
        Correlation {
            session: "test-session".into(),
            id: 7,
        }
    }
    #[test]
    fn legacy_and_binary_preserve_all_pixels_dimensions_and_stats() {
        let mut old = Vec::new();
        emit(&mut old, Protocol::Json, fixture(), None).unwrap();
        let legacy: Value = serde_json::from_slice(&old).unwrap();
        let mut new = Vec::new();
        emit(&mut new, Protocol::Frb1, fixture(), Some(&scope())).unwrap();
        assert_eq!(&new[..4], b"FRB1");
        let metadata_len = u32::from_le_bytes(new[4..8].try_into().unwrap()) as usize;
        let pixel_len = u32::from_le_bytes(new[8..12].try_into().unwrap()) as usize;
        let meta: Value = serde_json::from_slice(&new[12..12 + metadata_len]).unwrap();
        assert_eq!(pixel_len, 24);
        assert_eq!(new.len(), 12 + metadata_len + pixel_len);
        assert_eq!(
            base64::engine::general_purpose::STANDARD
                .decode(legacy["rgba"].as_str().unwrap())
                .unwrap(),
            new[12 + metadata_len..]
        );
        for field in ["width", "height", "stats", "type"] {
            assert_eq!(legacy[field], meta[field]);
        }
        assert_eq!(meta["session"], "test-session");
        assert_eq!(meta["id"], 7);
        assert_eq!(meta["encoding"], "rgba8");
        assert!(meta.get("rgba").is_none());
        assert_eq!(old, format!("{}\n",json!({"type":"frame","width":3,"height":2,"rgba":base64::engine::general_purpose::STANDARD.encode(fixture().rgba.unwrap()),"stats":{"render_ms":1.25,"label":"中文"}})).as_bytes());
    }
    #[test]
    fn controls_and_errors_are_correlated_without_pixels() {
        for reply in [
            Reply::control(json!({"type":"loaded"})),
            Reply::control(json!({"type":"stats","stats":{"gpu_memory":{"totalBytes":42}}})),
            Reply::error("invalid options"),
        ] {
            let expected = reply.metadata.clone();
            let mut wire = Vec::new();
            emit(&mut wire, Protocol::Frb1, reply, Some(&scope())).unwrap();
            assert_eq!(&wire[8..12], &[0; 4]);
            let meta: Value = serde_json::from_slice(&wire[12..]).unwrap();
            for (field, value) in expected.as_object().unwrap() {
                assert_eq!(&meta[field], value)
            }
            assert_eq!(meta["id"], 7);
            assert_eq!(meta["session"], "test-session");
        }
    }
    #[test]
    fn framed_pixel_budget_is_exact_and_checked_for_overflow() {
        assert_eq!(rgba_bytes(4096, 3072).unwrap(), MAX_RGBA_BYTES);
        for (width, height) in [(4096, 3073), (0, 1), (1, 0), (u64::MAX, 2), (u64::MAX, 1)] {
            assert!(rgba_bytes(width, height).is_err());
        }
    }
    #[test]
    fn invalid_lengths_and_identity_fail_before_any_write() {
        for (w, h) in [(0_u64, 2_u64), (3, 3), (u64::MAX, u64::MAX)] {
            let mut reply = fixture();
            reply.metadata["width"] = json!(w);
            reply.metadata["height"] = json!(h);
            let mut out = Vec::new();
            assert!(emit(&mut out, Protocol::Frb1, reply, Some(&scope())).is_err());
            assert!(out.is_empty())
        }
        let mut out = Vec::new();
        assert!(emit(&mut out, Protocol::Frb1, fixture(), None).is_err());
        assert!(out.is_empty());
        assert!(
            emit(
                &mut out,
                Protocol::Frb1,
                Reply::error("x".repeat(MAX_METADATA_BYTES)),
                Some(&scope())
            )
            .is_err()
        );
        assert!(out.is_empty());
        let mut reply = Reply::control(json!({"type":"stats"}));
        reply.rgba = Some(vec![1]);
        assert!(emit(&mut out, Protocol::Frb1, reply, Some(&scope())).is_err());
        assert!(out.is_empty());
    }
    #[test]
    fn identities_and_versions_fail_closed() {
        assert_eq!(Protocol::parse("json").unwrap(), Protocol::Json);
        assert_eq!(Protocol::parse("frb1").unwrap(), Protocol::Frb1);
        assert!(Protocol::parse("frb2").is_err());
        for message in [
            json!({}),
            json!({"session":"s","id":0}),
            json!({"session":"s","id":MAX_SAFE_ID+1}),
            json!({"session":"bad token","id":1}),
            json!({"session":"s","id":-1}),
        ] {
            assert!(Correlation::read(&message, None).is_err())
        }
        let first = Correlation::read(&json!({"session":"test-session","id":7}), None).unwrap();
        assert!(Correlation::read(&json!({"session":"test-session","id":8}), Some(&first)).is_ok());
        for msg in [
            json!({"session":"test-session","id":7}),
            json!({"session":"other-session","id":8}),
        ] {
            assert!(Correlation::read(&msg, Some(&first)).is_err())
        }
    }
    #[test]
    fn short_writes_complete_and_broken_pipe_propagates() {
        struct Short {
            bytes: Vec<u8>,
            fail_at: usize,
        }
        impl Write for Short {
            fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
                if self.bytes.len() >= self.fail_at {
                    return Err(std::io::ErrorKind::BrokenPipe.into());
                }
                let n = bytes.len().min(3).min(self.fail_at - self.bytes.len());
                self.bytes.extend_from_slice(&bytes[..n]);
                Ok(n)
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let mut expected = Vec::new();
        emit(&mut expected, Protocol::Frb1, fixture(), Some(&scope())).unwrap();
        let mut out = Short {
            bytes: Vec::new(),
            fail_at: usize::MAX,
        };
        emit(&mut out, Protocol::Frb1, fixture(), Some(&scope())).unwrap();
        assert_eq!(out.bytes, expected);
        let mut broken = Short {
            bytes: Vec::new(),
            fail_at: 17,
        };
        assert!(emit(&mut broken, Protocol::Frb1, fixture(), Some(&scope())).is_err());
        assert_eq!(broken.bytes.len(), 17);
    }
    /// A host-preallocated slot; nothing here touches a GPU or a real bridge.
    struct Slot(std::path::PathBuf);
    impl Slot {
        fn new() -> Self {
            use std::sync::atomic::{AtomicU32, Ordering};
            static NEXT: AtomicU32 = AtomicU32::new(0);
            let path = std::env::temp_dir().join(format!(
                "futureox-frs1-{}-{}.rgba",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            std::fs::File::create(&path)
                .unwrap()
                .set_len(crate::frame_shm::MIN_SLOT_BYTES)
                .unwrap();
            Self(path)
        }
        fn open(&self) -> FrameShm {
            FrameShm::open(&self.0).unwrap()
        }
        fn stored(&self, len: usize) -> Vec<u8> {
            use std::io::Read;
            let mut bytes = vec![0_u8; len];
            std::fs::File::open(&self.0)
                .unwrap()
                .read_exact(&mut bytes)
                .unwrap();
            bytes
        }
    }
    impl Drop for Slot {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.0);
        }
    }
    fn frs1(bytes: &[u8]) -> (Value, usize, usize) {
        assert_eq!(&bytes[..4], b"FRS1");
        let metadata = u32::from_le_bytes(bytes[4..8].try_into().unwrap()) as usize;
        let pixels = u32::from_le_bytes(bytes[8..12].try_into().unwrap()) as usize;
        // Pixels never ride stdout on the FRS1 wire.
        assert_eq!(bytes.len(), 12 + metadata);
        (
            serde_json::from_slice(&bytes[12..]).unwrap(),
            metadata,
            pixels,
        )
    }
    #[test]
    fn frames_leave_through_the_slot_with_a_pixel_free_header() {
        let slot = Slot::new();
        let mut shm = slot.open();
        let mut out = Vec::new();
        emit_with_shm(
            &mut out,
            Protocol::Frb1,
            fixture(),
            Some(&scope()),
            Some(&mut shm),
        )
        .unwrap();
        let (meta, _, pixels) = frs1(&out);
        assert_eq!(pixels, 24);
        let expected: Vec<u8> = (0..24).map(|n| n * 7).collect();
        assert_eq!(slot.stored(24), expected);
        for field in ["type", "width", "height", "stats"] {
            assert_eq!(
                meta[field],
                json!({"type":"frame","width":3,"height":2,"stats":{"render_ms":1.25,"label":"中文"}})
                    [field]
            );
        }
        assert_eq!(meta["session"], "test-session");
        assert_eq!(meta["id"], 7);
        assert_eq!(meta["encoding"], "rgba8");
        assert!(meta.get("rgba").is_none());
        // The slot is reused: the next frame overwrites from byte zero.
        let mut second = fixture();
        second.rgba = Some(vec![9; 24]);
        let mut out = Vec::new();
        emit_with_shm(
            &mut out,
            Protocol::Frb1,
            second,
            Some(&Correlation {
                session: "test-session".into(),
                id: 8,
            }),
            Some(&mut shm),
        )
        .unwrap();
        frs1(&out);
        assert_eq!(slot.stored(24), vec![9_u8; 24]);
    }
    #[test]
    fn controls_keep_the_frb1_wire_and_no_pixels() {
        let slot = Slot::new();
        let mut shm = slot.open();
        for reply in [
            Reply::control(json!({"type":"loaded"})),
            Reply::control(json!({"type":"stats","stats":{"gpu_memory":{"totalBytes":42}}})),
            Reply::error("invalid options"),
        ] {
            let mut out = Vec::new();
            emit_with_shm(
                &mut out,
                Protocol::Frb1,
                reply,
                Some(&scope()),
                Some(&mut shm),
            )
            .unwrap();
            assert_eq!(&out[..4], b"FRB1");
            assert_eq!(&out[8..12], &[0; 4]);
            let mut expected = Vec::new();
            emit(
                &mut expected,
                Protocol::Frb1,
                Reply::control(serde_json::from_slice(&out[12..]).unwrap()),
                Some(&scope()),
            )
            .unwrap();
            assert_eq!(out, expected);
        }
        assert_eq!(slot.stored(4), vec![0_u8; 4]);
    }
    #[test]
    fn invalid_frames_fail_before_the_slot_is_written() {
        let slot = Slot::new();
        let mut shm = slot.open();
        for (w, h) in [(0_u64, 2_u64), (3, 3), (u64::MAX, u64::MAX)] {
            let mut reply = fixture();
            reply.metadata["width"] = json!(w);
            reply.metadata["height"] = json!(h);
            let mut out = Vec::new();
            assert!(
                emit_with_shm(
                    &mut out,
                    Protocol::Frb1,
                    reply,
                    Some(&scope()),
                    Some(&mut shm)
                )
                .is_err()
            );
            assert!(out.is_empty());
        }
        // Oversized pixels are rejected before the slot or stdout changes.
        let mut reply = fixture();
        reply.rgba = Some(vec![1; MAX_RGBA_BYTES + 4]);
        let mut out = Vec::new();
        assert!(
            emit_with_shm(
                &mut out,
                Protocol::Frb1,
                reply,
                Some(&scope()),
                Some(&mut shm)
            )
            .is_err()
        );
        assert!(out.is_empty());
        assert!(
            emit_with_shm(
                &mut out,
                Protocol::Frb1,
                Reply::error("x".repeat(MAX_METADATA_BYTES)),
                Some(&scope()),
                Some(&mut shm)
            )
            .is_err()
        );
        let mut stray = Reply::control(json!({"type":"stats"}));
        stray.rgba = Some(vec![1]);
        assert!(
            emit_with_shm(
                &mut out,
                Protocol::Frb1,
                stray,
                Some(&scope()),
                Some(&mut shm)
            )
            .is_err()
        );
        // Identity is required, and the json protocol cannot carry a slot.
        assert!(emit_with_shm(&mut out, Protocol::Frb1, fixture(), None, Some(&mut shm)).is_err());
        assert!(
            emit_with_shm(
                &mut out,
                Protocol::Json,
                fixture(),
                Some(&scope()),
                Some(&mut shm)
            )
            .is_err()
        );
        assert!(out.is_empty());
        assert_eq!(slot.stored(4), vec![0_u8; 4]);
    }
    #[test]
    fn the_default_path_is_unchanged_without_a_slot() {
        let mut plain = Vec::new();
        emit(&mut plain, Protocol::Frb1, fixture(), Some(&scope())).unwrap();
        let mut with_option = Vec::new();
        emit_with_shm(
            &mut with_option,
            Protocol::Frb1,
            fixture(),
            Some(&scope()),
            None,
        )
        .unwrap();
        assert_eq!(plain, with_option);
        let mut legacy = Vec::new();
        emit(&mut legacy, Protocol::Json, fixture(), None).unwrap();
        let mut legacy_option = Vec::new();
        emit_with_shm(&mut legacy_option, Protocol::Json, fixture(), None, None).unwrap();
        assert_eq!(legacy, legacy_option);
    }
    #[test]
    fn chunked_load_assembles_multipart_utf8_across_byte_boundaries() {
        let doc = r#"{"schemaVersion":1,"name":"中文文档-🚀-payload","nodes":{"a":{"x":1}}}"#;
        let bytes = doc.as_bytes();
        // Deliberately split inside the multi-byte UTF-8 sequences for the CJK title and emoji.
        let split1 = doc.find('中').unwrap() + 1;
        let split2 = doc.find('🚀').unwrap() + 2;
        let parts = [&bytes[..split1], &bytes[split1..split2], &bytes[split2..]];
        let mut assembler = ChunkedLoadAssembler::new(MAX_CHUNKED_DOCUMENT_BYTES);
        for (index, part) in parts.iter().enumerate() {
            let msg = json!({
                "cmd": "loadChunk",
                "uploadId": "upload-utf8-1",
                "index": index,
                "totalChunks": parts.len(),
                "totalBytes": bytes.len(),
                "chunk": base64::engine::general_purpose::STANDARD.encode(part),
            });
            let outcome = assembler.accept(&msg).unwrap();
            if index + 1 < parts.len() {
                assert!(assembler.is_active());
                assert!(
                    matches!(outcome, ChunkedLoadOutcome::Accepted { index: i, .. } if i == index)
                );
            } else {
                assert!(!assembler.is_active());
                assert_eq!(
                    outcome,
                    ChunkedLoadOutcome::Completed {
                        document: doc.to_owned(),
                        extra_font: None,
                    }
                );
            }
        }
    }

    #[test]
    fn chunked_load_rejects_out_of_order_corrupt_and_oversized_transfers_atomically() {
        let mut assembler = ChunkedLoadAssembler::new(1024);
        let b64 = |s: &[u8]| base64::engine::general_purpose::STANDARD.encode(s);

        // Must start at index 0.
        assert!(
            assembler
                .accept(&json!({
                    "cmd": "loadChunk", "uploadId": "u1", "index": 1, "totalChunks": 2,
                    "totalBytes": 4, "chunk": b64(b"ab"),
                }))
                .is_err()
        );
        assert!(!assembler.is_active());

        // > 512 MiB hard ceiling and > session limit fail closed.
        let mut full = ChunkedLoadAssembler::new(usize::MAX);
        assert_eq!(full.max_document_bytes(), MAX_CHUNKED_DOCUMENT_BYTES);
        let err = full
            .accept(&json!({
                "cmd": "loadChunk", "uploadId": "u-big", "index": 0, "totalChunks": 2,
                "totalBytes": MAX_CHUNKED_DOCUMENT_BYTES + 1, "chunk": b64(b"{"),
            }))
            .unwrap_err();
        assert!(err.contains("NATIVE_RENDER_TOO_LARGE"));
        assert!(!full.is_active());

        // Mid-transfer uploadId mismatch drops partial buffer immediately.
        assert!(
            assembler
                .accept(&json!({
                    "cmd": "loadChunk", "uploadId": "u2", "index": 0, "totalChunks": 2,
                    "totalBytes": 6, "chunk": b64(b"abc"),
                }))
                .is_ok()
        );
        assert!(assembler.is_active());
        assert!(
            assembler
                .accept(&json!({
                    "cmd": "loadChunk", "uploadId": "u-other", "index": 1, "totalChunks": 2,
                    "totalBytes": 6, "chunk": b64(b"def"),
                }))
                .is_err()
        );
        assert!(!assembler.is_active());

        // Out-of-order second chunk drops partial buffer immediately.
        assert!(
            assembler
                .accept(&json!({
                    "cmd": "loadChunk", "uploadId": "u3", "index": 0, "totalChunks": 3,
                    "totalBytes": 9, "chunk": b64(b"abc"),
                }))
                .is_ok()
        );
        assert!(
            assembler
                .accept(&json!({
                    "cmd": "loadChunk", "uploadId": "u3", "index": 2, "totalChunks": 3,
                    "totalBytes": 9, "chunk": b64(b"ghi"),
                }))
                .is_err()
        );
        assert!(!assembler.is_active());

        // Corrupt base64 drops partial buffer.
        assert!(
            assembler
                .accept(&json!({
                    "cmd": "loadChunk", "uploadId": "u4", "index": 0, "totalChunks": 2,
                    "totalBytes": 6, "chunk": b64(b"abc"),
                }))
                .is_ok()
        );
        assert!(
            assembler
                .accept(&json!({
                    "cmd": "loadChunk", "uploadId": "u4", "index": 1, "totalChunks": 2,
                    "totalBytes": 6, "chunk": "!!!not-base64!!!",
                }))
                .is_err()
        );
        assert!(!assembler.is_active());

        // Declared totalBytes mismatch on final chunk fails closed.
        assert!(
            assembler
                .accept(&json!({
                    "cmd": "loadChunk", "uploadId": "u5", "index": 0, "totalChunks": 2,
                    "totalBytes": 10, "chunk": b64(b"abc"),
                }))
                .is_ok()
        );
        assert!(
            assembler
                .accept(&json!({
                    "cmd": "loadChunk", "uploadId": "u5", "index": 1, "totalChunks": 2,
                    "totalBytes": 10, "chunk": b64(b"def"),
                }))
                .is_err()
        );
        assert!(!assembler.is_active());

        // Invalid UTF-8 bytes fail closed on assembly.
        assert!(
            assembler
                .accept(&json!({
                    "cmd": "loadChunk", "uploadId": "u6", "index": 0, "totalChunks": 1,
                    "totalBytes": 2, "chunk": b64(&[0xff, 0xfe]),
                }))
                .is_err()
        );
        assert!(!assembler.is_active());

        // Non-canonical trailing pad bits are rejected instead of decoding aliases.
        for chunk in ["AB==", "YR=="] {
            let mut strict = ChunkedLoadAssembler::new(1024);
            assert!(
                strict
                    .accept(&json!({
                        "cmd": "loadChunk", "uploadId": "u-pad", "index": 0, "totalChunks": 1,
                        "totalBytes": 1, "chunk": chunk,
                    }))
                    .is_err()
            );
            assert!(!strict.is_active());
        }
    }
}
