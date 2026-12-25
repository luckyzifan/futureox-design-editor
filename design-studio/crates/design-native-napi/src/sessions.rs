//! Safe in-process kernel session registry for the native Node-API addon.
//!
//! Keeps all session state bounded (`MAX_SESSIONS = 64`), isolated per handle,
//! and fail-closed with structured error codes (never exposing raw document
//! payloads in diagnostics).

use futureox_design_kernel::{
    editing::DocumentPatch,
    math::Transform,
    renderer::{Engine, RenderOptions},
};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap};
use std::fmt;
use std::sync::{Mutex, OnceLock};

pub const MAX_SESSIONS: usize = 64;
pub const NAPI_ABI_VERSION: u32 = 8;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BridgeError {
    InvalidArgument(&'static str),
    SessionLimitReached,
    UnknownSession,
    LockPoisoned,
    KernelRejected(String),
    EncodeFailed(String),
}

impl BridgeError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::InvalidArgument(_) => "INVALID_ARGUMENT",
            Self::SessionLimitReached => "SESSION_LIMIT_REACHED",
            Self::UnknownSession => "UNKNOWN_SESSION",
            Self::LockPoisoned => "INTERNAL_LOCK_POISONED",
            Self::KernelRejected(_) => "KERNEL_REJECTED",
            Self::EncodeFailed(_) => "ENCODE_FAILED",
        }
    }
}

impl fmt::Display for BridgeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidArgument(msg) => write!(f, "{msg}"),
            Self::SessionLimitReached => write!(f, "Maximum in-process kernel sessions reached"),
            Self::UnknownSession => write!(f, "Unknown native kernel session handle"),
            Self::LockPoisoned => write!(f, "Native kernel session registry unavailable"),
            Self::KernelRejected(msg) | Self::EncodeFailed(msg) => write!(f, "{msg}"),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AddonInfo {
    abi_version: u32,
    crate_name: &'static str,
    max_sessions: usize,
    zero_stdio_ipc: bool,
    electron_sandbox_safe_buffers: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LoadSummaryResponse {
    node_count: usize,
    first_page_id: Option<String>,
}

struct SessionTable {
    next_handle: u32,
    sessions: HashMap<u32, Engine>,
}

impl Default for SessionTable {
    fn default() -> Self {
        Self {
            next_handle: 1,
            sessions: HashMap::new(),
        }
    }
}

fn registry() -> &'static Mutex<SessionTable> {
    static TABLE: OnceLock<Mutex<SessionTable>> = OnceLock::new();
    TABLE.get_or_init(|| Mutex::new(SessionTable::default()))
}

pub fn addon_info_json() -> String {
    serde_json::to_string(&AddonInfo {
        abi_version: NAPI_ABI_VERSION,
        crate_name: "futureox-design-native-napi",
        max_sessions: MAX_SESSIONS,
        zero_stdio_ipc: true,
        electron_sandbox_safe_buffers: true,
    })
    .unwrap_or_else(|_| "{}".to_owned())
}

pub fn create_session() -> Result<u32, BridgeError> {
    let mut guard = registry().lock().map_err(|_| BridgeError::LockPoisoned)?;
    if guard.sessions.len() >= MAX_SESSIONS {
        return Err(BridgeError::SessionLimitReached);
    }
    let mut handle = guard.next_handle;
    while handle == 0 || guard.sessions.contains_key(&handle) {
        handle = handle.wrapping_add(1);
    }
    guard.next_handle = handle.wrapping_add(1).max(1);
    guard.sessions.insert(handle, Engine::new());
    Ok(handle)
}

pub fn destroy_session(handle: u32) -> Result<bool, BridgeError> {
    let mut guard = registry().lock().map_err(|_| BridgeError::LockPoisoned)?;
    Ok(guard.sessions.remove(&handle).is_some())
}

fn with_session<T>(
    handle: u32,
    f: impl FnOnce(&mut Engine) -> Result<T, BridgeError>,
) -> Result<T, BridgeError> {
    let mut guard = registry().lock().map_err(|_| BridgeError::LockPoisoned)?;
    let engine = guard
        .sessions
        .get_mut(&handle)
        .ok_or(BridgeError::UnknownSession)?;
    f(engine)
}

/// Install the host-selected fallback font in this session only.
pub fn load_default_font(handle: u32, data: &[u8]) -> Result<(), BridgeError> {
    if data.is_empty() || data.len() > futureox_design_kernel::capacity::host_font_bytes_limit() {
        return Err(BridgeError::InvalidArgument(
            "Default font exceeds host byte allowance",
        ));
    }
    with_session(handle, |engine| {
        engine.load_font(data).map_err(BridgeError::KernelRejected)
    })
}

pub fn load_document(handle: u32, json: &str) -> Result<String, BridgeError> {
    with_session(handle, |engine| {
        let summary = engine
            .load_document_with_summary(json)
            .map_err(BridgeError::KernelRejected)?;
        serde_json::to_string(&LoadSummaryResponse {
            node_count: summary.node_count,
            first_page_id: summary.first_page_id,
        })
        .map_err(|err| BridgeError::EncodeFailed(err.to_string()))
    })
}

pub fn apply_document_patch(handle: u32, patch_json: &str) -> Result<String, BridgeError> {
    let patch: DocumentPatch = serde_json::from_str(patch_json)
        .map_err(|_| BridgeError::InvalidArgument("Invalid DocumentPatch JSON"))?;
    with_session(handle, |engine| {
        let damage = engine
            .apply_document_patch_with_damage(&patch)
            .map_err(BridgeError::KernelRejected)?;
        serde_json::to_string(&damage).map_err(|err| BridgeError::EncodeFailed(err.to_string()))
    })
}

pub fn apply_interaction_transforms(
    handle: u32,
    transforms_json: &str,
) -> Result<bool, BridgeError> {
    let transforms: BTreeMap<String, Transform> = serde_json::from_str(transforms_json)
        .map_err(|_| BridgeError::InvalidArgument("Invalid interaction transform map JSON"))?;
    with_session(handle, |engine| {
        engine
            .apply_interaction_transforms(&transforms)
            .map_err(BridgeError::KernelRejected)
    })
}

pub fn compile_gpu_packet(handle: u32, options_json: &str) -> Result<Vec<u8>, BridgeError> {
    let options: RenderOptions = serde_json::from_str(options_json)
        .map_err(|_| BridgeError::InvalidArgument("Invalid RenderOptions JSON"))?;
    with_session(handle, |engine| {
        let scene = engine
            .compile_gpu(&options)
            .map_err(BridgeError::KernelRejected)?;
        futureox_design_gpu_packet::frame_wire::encode(&scene).map_err(BridgeError::EncodeFailed)
    })
}

pub fn render_rgba(handle: u32, options_json: &str) -> Result<Vec<u8>, BridgeError> {
    let options: RenderOptions = serde_json::from_str(options_json)
        .map_err(|_| BridgeError::InvalidArgument("Invalid RenderOptions JSON"))?;
    with_session(handle, |engine| {
        engine.render(&options).map_err(BridgeError::KernelRejected)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn in_process_session_lifecycle_load_pose_compile_and_render() {
        let info: serde_json::Value = serde_json::from_str(&addon_info_json()).unwrap();
        assert_eq!(info["abiVersion"], NAPI_ABI_VERSION);
        assert_eq!(info["zeroStdioIpc"], true);

        let handle = create_session().unwrap();
        let doc = json!({
            "schemaVersion": 38,
            "id": "napi-session-test",
            "name": "N-API Session",
            "pages": [{"id": "p1", "name": "Page 1", "background": "#ffffff", "children": ["rect"]}],
            "nodes": {
                "rect": {
                    "id": "rect",
                    "kind": "rectangle",
                    "name": "Rect",
                    "width": 32.0,
                    "height": 32.0,
                    "transform": [1.0, 0.0, 0.0, 1.0, 8.0, 8.0],
                    "fills": [{"kind": "solid", "color": "#ff3300"}]
                }
            }
        });
        let summary: serde_json::Value =
            serde_json::from_str(&load_document(handle, &doc.to_string()).unwrap()).unwrap();
        assert_eq!(summary["nodeCount"], 1);
        assert_eq!(summary["firstPageId"], "p1");

        let opts = json!({
            "pageId": "p1",
            "width": 48,
            "height": 48,
            "view": { "x": 0.0, "y": 0.0, "zoom": 1.0 }
        })
        .to_string();
        let packet = compile_gpu_packet(handle, &opts).unwrap();
        assert!(!packet.is_empty(), "binary GPU packet must be non-empty");

        let rgba = render_rgba(handle, &opts).unwrap();
        assert_eq!(rgba.len(), 48 * 48 * 4);
        // Pixel (16, 16) sits inside the red rectangle [8..40, 8..40].
        let px = (16 * 48 + 16) * 4;
        assert_eq!(&rgba[px..px + 4], &[0xff, 0x33, 0x00, 0xff]);

        // In-process pose drag moves the rectangle by (+16, 0).
        let moved = json!({ "rect": [1.0, 0.0, 0.0, 1.0, 24.0, 8.0] }).to_string();
        assert!(apply_interaction_transforms(handle, &moved).unwrap());
        let rgba_moved = render_rgba(handle, &opts).unwrap();
        // Former left edge (12, 16) is now white page background; (30, 16) is red.
        let old_px = (16 * 48 + 12) * 4;
        let new_px = (16 * 48 + 30) * 4;
        assert_eq!(&rgba_moved[old_px..old_px + 4], &[0xff, 0xff, 0xff, 0xff]);
        assert_eq!(&rgba_moved[new_px..new_px + 4], &[0xff, 0x33, 0x00, 0xff]);

        assert!(destroy_session(handle).unwrap());
        assert!(!destroy_session(handle).unwrap());
        assert_eq!(
            render_rgba(handle, &opts).unwrap_err(),
            BridgeError::UnknownSession
        );
    }
}
