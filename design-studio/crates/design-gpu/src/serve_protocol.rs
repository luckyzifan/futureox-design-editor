//! FRB1 responses carry raw pixels. Explicit legacy JSON uses Base64.
use base64::Engine as _;
use futureox_design_gpu::frame_shm::FrameShm;
use serde_json::{Value, json};
use std::io::Write;
pub const MAX_METADATA_BYTES: usize = 64 * 1024;
pub const MAX_RGBA_BYTES: usize = 48 * 1024 * 1024;
pub const MAX_REQUEST_BYTES: usize = 64 * 1024 * 1024;
const MAX_SAFE_ID: u64 = 9_007_199_254_740_991;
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
            reply.metadata["rgba"] = json!(base64::engine::general_purpose::STANDARD.encode(rgba));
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
    let mut header = [0_u8; 12];
    header[..4].copy_from_slice(FRB1);
    header[4..8].copy_from_slice(&(envelope.metadata.len() as u32).to_le_bytes());
    header[8..12].copy_from_slice(&(rgba.len() as u32).to_le_bytes());
    out.write_all(&header)
        .and_then(|()| out.write_all(&envelope.metadata))
        .and_then(|()| out.write_all(rgba))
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
    let mut header = [0_u8; 12];
    header[..4].copy_from_slice(if envelope.frame { FRS1 } else { FRB1 });
    header[4..8].copy_from_slice(&(envelope.metadata.len() as u32).to_le_bytes());
    header[8..12].copy_from_slice(&(rgba.len() as u32).to_le_bytes());
    out.write_all(&header)
        .and_then(|()| out.write_all(&envelope.metadata))
        .and_then(|()| out.flush())
        .map_err(|e| e.to_string())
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
                .set_len(futureox_design_gpu::frame_shm::MIN_SLOT_BYTES)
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
}
