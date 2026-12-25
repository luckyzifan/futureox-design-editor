//! Native preparation sessions. The desktop host owns transport and lifetime;
//! document/layout/geometry and image export use the same Engine as WASM.
use crate::Engine;
use serde_json::{Value, json};
#[cfg(not(target_arch = "wasm32"))]
mod source_hit;
#[cfg(not(target_arch = "wasm32"))]
mod source_snapshot;
mod preparation_protocol {
    include!(concat!(env!("OUT_DIR"), "/preparation_methods.rs"));
}

#[derive(Default)]
struct Lane {
    engine: Engine,
    source: Option<String>,
    reusable: bool,
    receipt: Option<StateReceipt>,
    source_storage: bool,
    #[cfg(not(target_arch = "wasm32"))]
    source_access: Option<source_snapshot::Access>,
}
impl Lane {
    /// Whether this lane still has no document, source, receipt or access state
    /// that could be invalidated by adopting the canvas lane's font handle.
    fn pristine_for_shared_fonts(&self) -> bool {
        #[cfg(not(target_arch = "wasm32"))]
        if self.source_access.is_some() {
            return false;
        }
        !self.reusable
            && self.source.is_none()
            && self.receipt.is_none()
            && !self.source_storage
            && self.engine.doc.is_none()
            && self.engine.authored_document().is_none()
    }
}
pub struct Preparation {
    lanes: [Lane; 2],
    owner: String,
    sequence: u64,
    operation: u64,
}
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct StateReceipt {
    protocol: u8,
    session_generation: String,
    canvas_owner: String,
    document_incarnation: String,
    lane: String,
    synchronized_revision: String,
    resource_epoch: String,
    nonce: String,
}
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DeriveRequest {
    operation_id: u64,
    base_receipt: StateReceipt,
    target: String,
    expected_target: Option<StateReceipt>,
    delta: Vec<Value>,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct CompactTransformsPatch {
    transforms: std::collections::BTreeMap<String, crate::math::Transform>,
}

pub(crate) fn parse_document_patch_or_transforms(
    engine: &Engine,
    raw: &str,
) -> Result<crate::editing::DocumentPatch, String> {
    use std::collections::BTreeMap;
    if raw.len() <= 262_144 && raw.trim_start().starts_with("{\"transforms\"") {
        let compact: CompactTransformsPatch =
            crate::parse_json_str_fast(raw).map_err(|e| format!("Invalid patch: {e}"))?;
        if compact.transforms.is_empty() {
            return Err("Invalid patch: transforms cannot be empty".into());
        }
        let doc = engine.authored_document().ok_or("No document loaded")?;
        let mut nodes = BTreeMap::new();
        for (id, transform) in compact.transforms {
            if !transform.0.iter().all(|value| value.is_finite()) {
                return Err("Invalid patch: non-finite transform".into());
            }
            let mut node = doc
                .nodes
                .get(&id)
                .ok_or("Missing node in transform patch")?
                .clone();
            node.transform = transform;
            nodes.insert(id, Some(node));
        }
        return Ok(crate::editing::DocumentPatch {
            nodes,
            fields: BTreeMap::new(),
        });
    }
    crate::parse_json_str_fast(raw).map_err(|e| format!("Invalid patch: {e}"))
}

fn bitmap_rotation_patch(
    engine: &Engine,
    value: &str,
) -> Result<crate::editing::DocumentPatch, String> {
    use std::collections::BTreeMap;
    if value.len() > 65536 {
        return Err("Bitmap rotation patch exceeds budget".into());
    }
    let transforms: BTreeMap<String, crate::math::Transform> =
        crate::parse_json_str_fast(value)
            .map_err(|error| format!("Invalid bitmap rotation patch: {error}"))?;
    if transforms.len() != 1 {
        return Err("Bitmap rotation patch must affect one node".into());
    }
    let (id, transform) = transforms.into_iter().next().unwrap();
    let mut node = engine
        .authored_document()
        .and_then(|doc| doc.nodes.get(&id))
        .ok_or("Missing bitmap rotation node")?
        .clone();
    if !node.children.is_empty()
        || !node
            .fills
            .iter()
            .any(|paint| paint.visible && paint.kind == "image")
        || node
            .effects
            .iter()
            .any(|effect| effect.visible && effect.kind != "color-controls")
        || !transform.0.iter().all(|value| value.is_finite())
        || node.transform.0[..4]
            .iter()
            .zip(&transform.0)
            .all(|(a, b)| a.to_bits() == b.to_bits())
    {
        return Err("Invalid bitmap rotation patch".into());
    }
    node.transform = transform;
    Ok(crate::editing::DocumentPatch {
        nodes: BTreeMap::from([(id, Some(node))]),
        fields: Default::default(),
    })
}
fn session_owner() -> String {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    format!(
        "{}-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos(),
        NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    )
}
#[cfg(not(target_arch = "wasm32"))]
std::thread_local! {
    static NATIVE_PACKET_SCOPE: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}
#[cfg(not(target_arch = "wasm32"))]
struct NativePacketScope(bool);
#[cfg(not(target_arch = "wasm32"))]
impl NativePacketScope {
    fn enter() -> Self {
        Self(NATIVE_PACKET_SCOPE.with(|flag| flag.replace(true)))
    }
}
#[cfg(not(target_arch = "wasm32"))]
impl Drop for NativePacketScope {
    fn drop(&mut self) {
        NATIVE_PACKET_SCOPE.with(|flag| flag.set(self.0));
    }
}
pub(crate) fn native_packet_scope() -> bool {
    #[cfg(not(target_arch = "wasm32"))]
    {
        NATIVE_PACKET_SCOPE.with(|flag| flag.get())
    }
    #[cfg(target_arch = "wasm32")]
    {
        false
    }
}

pub struct Reply {
    pub metadata: Value,
    pub bytes: Vec<u8>,
}
impl Preparation {
    /// Native acquisition boundary for the next renderer stage. This returns
    /// authored records with explicit cold identities, never a partial Engine
    /// or an edit/export baseline. Uses only the host-admitted lane descriptor.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn source_viewport_demand(
        &mut self,
        lane: &str,
        camera: crate::math::Transform,
        viewport: crate::math::Rect,
        cancel: &std::sync::atomic::AtomicBool,
    ) -> Result<crate::scene_demand::LoadedDemand, String> {
        let index = match lane {
            "canvas" => 0,
            "interaction" => 1,
            _ => return Err("Invalid preparation lane".into()),
        };
        let lane = &mut self.lanes[index];
        if lane.receipt.is_none() {
            return Err("Unsynchronized source demand lane".into());
        }
        lane.source_access
            .as_mut()
            .ok_or("No immutable source demand owner")?
            .viewport(&mut lane.engine, camera, viewport, cancel)
    }
    /// Independent cold compilers need identical test-only wire scopes
    /// to compare every packet byte, including the resource receipt.
    #[cfg(all(test, not(target_arch = "wasm32")))]
    pub(crate) fn for_packet_comparison(font: &[u8]) -> Result<Self, String> {
        Ok(Self {
            owner: "packet-comparison".to_owned(),
            ..Self::new(font)?
        })
    }
    pub fn new(font: &[u8]) -> Result<Self, String> {
        let mut canvas = Lane::default();
        canvas.engine.load_font(font)?;
        let mut interaction = Lane::default();
        interaction.engine.fonts = canvas.engine.fonts.clone();
        Ok(Self {
            lanes: [canvas, interaction],
            owner: session_owner(),
            sequence: 0,
            operation: 0,
        })
    }
    /// True only while the interaction lane is still the untouched font-only
    /// copy from `new`. Any document/source operation (including one that was
    /// later reset) keeps the lanes on independent font handles, configured
    /// lane by lane as before.
    fn pristine_font_sharing(&self) -> bool {
        self.sequence == 0
            && self.lanes[0].pristine_for_shared_fonts()
            && self.lanes[1].pristine_for_shared_fonts()
    }
    pub fn enable_local_sketch_ui(&mut self) {
        if self.pristine_font_sharing() {
            self.lanes[0].engine.fonts.enable_local_sketch_ui();
            self.lanes[1].engine.fonts = self.lanes[0].engine.fonts.clone();
            return;
        }
        for lane in &mut self.lanes {
            lane.engine.fonts.enable_local_sketch_ui();
        }
    }
    /// Resolve non-embedded Sketch source names from the host font directories
    /// on every document load. This is independent of the macOS UI face set.
    pub fn enable_local_source_fonts(&mut self) {
        if self.pristine_font_sharing() {
            self.lanes[0].engine.fonts.enable_local_source_fonts();
            self.lanes[1].engine.fonts = self.lanes[0].engine.fonts.clone();
            return;
        }
        for lane in &mut self.lanes {
            lane.engine.fonts.enable_local_source_fonts();
        }
    }
    /// Install host-owned platform fallback faces in every preparation lane.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn install_platform_fallbacks_json(&mut self, spec: &str) -> usize {
        if self.pristine_font_sharing() {
            let installed = self.lanes[0]
                .engine
                .fonts
                .install_platform_fallbacks_json(spec);
            self.lanes[1].engine.fonts = self.lanes[0].engine.fonts.clone();
            return installed * 2;
        }
        self.lanes
            .iter_mut()
            .map(|lane| lane.engine.fonts.install_platform_fallbacks_json(spec))
            .sum()
    }
    fn mint(
        &mut self,
        index: usize,
        previous: Option<StateReceipt>,
        new_document: bool,
    ) -> StateReceipt {
        self.sequence = self
            .sequence
            .checked_add(1)
            .expect("preparation receipt exhausted");
        let serial = self.sequence.to_string();
        let receipt = StateReceipt {
            protocol: 1,
            session_generation: self.owner.clone(),
            canvas_owner: self.owner.clone(),
            document_incarnation: if new_document {
                serial.clone()
            } else {
                previous
                    .as_ref()
                    .map(|r| r.document_incarnation.clone())
                    .unwrap_or_else(|| serial.clone())
            },
            lane: if index == 0 { "canvas" } else { "interaction" }.into(),
            synchronized_revision: serial.clone(),
            resource_epoch: serial.clone(),
            nonce: serial,
        };
        self.lanes[index]
            .engine
            .bind_frame_scene_scope(&serde_json::to_string(&receipt).expect("owned receipt"))
            .expect("owned scope");
        self.lanes[index].receipt = Some(receipt.clone());
        receipt
    }
    fn derive(&mut self, index: usize, args: &[Value]) -> Result<Reply, String> {
        if index != 1
            || args.len() != 1
            || serde_json::to_vec(&args[0])
                .map_err(|e| e.to_string())?
                .len()
                > 8192
        {
            return Err("DERIVE_SCHEMA".into());
        }
        if !args[0]
            .as_object()
            .is_some_and(|o| o.len() == 5 && o.contains_key("expectedTarget"))
        {
            return Err("DERIVE_SCHEMA".into());
        }
        if self.sequence == u64::MAX {
            return Err(crate::error_codes::PREPARATION_SESSION_EXHAUSTED.into());
        }
        let request: DeriveRequest =
            serde_json::from_value(args[0].clone()).map_err(|_| "DERIVE_SCHEMA")?;
        if request.operation_id == 0
            || request.operation_id > 9_007_199_254_740_991
            || request.target != "interaction"
            || !request.delta.is_empty()
        {
            return Err("DERIVE_SCHEMA".into());
        }
        // Single-session high-watermark: never replay an uncertain operation.
        if request.operation_id <= self.operation {
            return Err("DERIVE_RETRY_REJECTED".into());
        }
        self.operation = request.operation_id;
        if self.lanes[0].receipt.as_ref() != Some(&request.base_receipt) {
            return Err("STALE_BASE".into());
        }
        if self.lanes[1].receipt != request.expected_target {
            return Err("STALE_TARGET".into());
        }
        if self.lanes[0].engine.image_mips() != self.lanes[1].engine.image_mips() {
            return Err("RESOURCE_POLICY_MISMATCH".into());
        }
        #[cfg(not(target_arch = "wasm32"))]
        let lazy_fork = self.lanes[0]
            .source_access
            .as_ref()
            .is_some_and(source_snapshot::Access::can_fork_lazy);
        #[cfg(target_arch = "wasm32")]
        let lazy_fork = false;
        #[cfg(not(target_arch = "wasm32"))]
        if !lazy_fork {
            let lane = &mut self.lanes[0];
            if let Some(source) = &mut lane.source_access {
                source.ensure_complete(
                    &mut lane.engine,
                    &std::sync::atomic::AtomicBool::new(false),
                )?;
            }
        }
        let candidate = if lazy_fork {
            self.lanes[0].engine.snapshot_worker()
        } else {
            self.lanes[0]
                .engine
                .snapshot_static_worker()
                .ok_or(crate::error_codes::DERIVE_UNSUPPORTED_STATE)?
        };
        #[cfg_attr(target_arch = "wasm32", allow(unused_mut))]
        let mut settings = candidate.color_settings();
        #[cfg(not(target_arch = "wasm32"))]
        if lazy_fork && let Some(access) = self.lanes[0].source_access.as_ref() {
            settings = access.settings();
        }
        let settings = serde_json::to_string(&settings).map_err(|e| e.to_string())?;
        // All fallible work precedes publication. Immutable resources remain Arc-owned.
        self.lanes[1] = Lane {
            engine: candidate,
            reusable: true,
            source_storage: self.lanes[0].source_storage,
            #[cfg(not(target_arch = "wasm32"))]
            source_access: self.lanes[0].source_access.clone(),
            ..Lane::default()
        };
        let receipt = self.mint(1, Some(request.base_receipt), false);
        Ok(Reply {
            metadata: json!({"stateReceipt":receipt,"settings":settings,"documentFork":true}),
            bytes: Vec::new(),
        })
    }
    #[cfg(not(target_arch = "wasm32"))]
    pub fn render_with_bitmaps(
        &mut self,
        lane: &str,
        method: &str,
        args: &[Value],
        directory: crate::source_bitmap_pixels::Directory,
    ) -> Result<Reply, String> {
        if !matches!(
            method,
            "render_linear"
                | "render_png"
                | "render_color_png"
                | "render_region_png"
                | "render_cpu_frame"
        ) {
            return Err("Invalid source bitmap render request".into());
        }
        let index = match lane {
            "canvas" => 0,
            "interaction" => 1,
            _ => return Err("Invalid preparation lane".into()),
        };
        let access = crate::source_bitmap_pixels::Access::new(directory);
        let access = if method == "render_cpu_frame" {
            access.for_cpu_frame()
        } else {
            access
        };
        self.lanes[index]
            .engine
            .set_source_bitmaps(Some(access.clone()));
        let result = self.request(lane, method, args);
        self.lanes[index].engine.set_source_bitmaps(None);
        access.check()?;
        result
    }
    pub fn request(&mut self, lane: &str, method: &str, args: &[Value]) -> Result<Reply, String> {
        let index = match lane {
            "canvas" => 0,
            "interaction" => 1,
            _ => return Err("Invalid preparation lane".into()),
        };
        let source = method == "load_source_snapshot"
            || method == "derive_document_v1" && self.lanes[0].source_storage
            || method != "load_document" && self.lanes[index].source_storage;
        crate::capacity::with_source_storage_scope(source, || {
            self.request_scoped(lane, method, args)
        })
    }
    fn request_scoped(
        &mut self,
        lane: &str,
        method: &str,
        args: &[Value],
    ) -> Result<Reply, String> {
        let index = match lane {
            "canvas" => 0,
            "interaction" => 1,
            _ => return Err("Invalid preparation lane".into()),
        };
        // Names come from the shared protocol. Unknown methods stop before any
        // receipt or source mutation; known methods keep their existing arms.
        if !preparation_protocol::known_preparation_method(method) {
            return Err("Unsupported native preparation method".into());
        }
        if method == "preparation_capabilities_v1" {
            return Ok(Reply {
                metadata: json!({"value":{"protocol":1,"emptyDeltaDerivation":true,"guardedPatchReceiptV1":true,
                "bitmapRotationPatch":true,"nativeSourceSnapshot":cfg!(not(target_arch="wasm32"))}}),
                bytes: Vec::new(),
            });
        }
        if method == "derive_document_v1" {
            return self.derive(index, args);
        }
        if method == "reset_interaction_document" {
            if index != 1 || !args.is_empty() {
                return Err("Invalid interaction reset".into());
            }
            let lane = &mut self.lanes[index];
            let mut fonts = lane.engine.fonts.with_resources(&Default::default())?;
            fonts.install_local_fonts_json("[]")?;
            let mut engine = Engine::with_fonts(fonts);
            engine.set_image_mips(lane.engine.image_mips());
            *lane = Lane {
                engine,
                ..Lane::default()
            };
            return Ok(Reply {
                metadata: json!({"stateReceipt":null}),
                bytes: Vec::new(),
            });
        }
        let mut bitmap_rotation = false;
        let mut analytic_display_scale = None;
        if method == "apply_document_patch_with_damage" && args.len() > 1 {
            let options = args[1].as_object().ok_or("PATCH_GUARD_SCHEMA")?;
            bitmap_rotation =
                index == 0 && options.get("bitmapRotation").and_then(Value::as_bool) == Some(true);
            if index == 0 && !bitmap_rotation {
                analytic_display_scale = options
                    .get("analyticDisplayDamage")
                    .and_then(Value::as_f64)
                    .filter(|scale| (0.5..=64.).contains(scale));
            }
            let receipt = options.get("expectedBaseReceipt");
            if args.len() != 2
                || options.is_empty()
                || options.len()
                    != usize::from(bitmap_rotation)
                        + usize::from(receipt.is_some())
                        + usize::from(analytic_display_scale.is_some())
            {
                return Err("PATCH_GUARD_SCHEMA".into());
            }
            if let Some(receipt) = receipt {
                let expected: StateReceipt =
                    serde_json::from_value(receipt.clone()).map_err(|_| "PATCH_GUARD_SCHEMA")?;
                if expected.protocol != 1 {
                    return Err("PATCH_GUARD_SCHEMA".into());
                }
                if self.lanes[index].receipt.as_ref() != Some(&expected) {
                    return Err("STALE_BASE".into());
                }
                if self.sequence == u64::MAX {
                    return Err(crate::error_codes::PREPARATION_SESSION_EXHAUSTED.into());
                }
            }
        }
        let source_load = method == "load_source_snapshot";
        let mutation = source_load
            || matches!(
                method,
                "initialize"
                    | "load_document"
                    | "apply_document_patch_with_damage"
                    | "apply_interaction_transforms"
            );
        #[cfg(not(target_arch = "wasm32"))]
        if matches!(
            method,
            "initialize"
                | "apply_document_patch_with_damage"
                | "apply_interaction_transforms"
                | "render_region_png"
                | "render_cpu_frame"
                | "render_linear"
                | "render_png"
                | "render_color_png"
        ) {
            let lane = &mut self.lanes[index];
            if let Some(source) = &mut lane.source_access {
                source.ensure_complete(
                    &mut lane.engine,
                    &std::sync::atomic::AtomicBool::new(false),
                )?;
            }
        }
        // Failed legacy mutation cannot leave a receipt claiming synchronization.
        let previous = if mutation {
            self.lanes[index].receipt.take()
        } else {
            None
        };
        #[cfg(not(target_arch = "wasm32"))]
        if mutation
            && !source_load
            && method != "load_document"
            && self.lanes[index].source_access.take().is_some()
        {
            self.lanes[index].engine.invalidate_frame_scene_request();
            self.lanes[index].engine.frame_scene.limit_retention(None);
        }
        let string = |index: usize| -> Result<&str, String> {
            let value = args
                .get(index)
                .and_then(Value::as_str)
                .ok_or("Expected string argument")?;
            crate::capacity::check_document_bytes(value.len())?;
            Ok(value)
        };
        let mut fork = false;
        if method == "load_document"
            && index == 1
            && self.lanes[0].reusable
            && self.lanes[0].engine.image_mips() == self.lanes[1].engine.image_mips()
        {
            let json = string(0)?;
            let engine = if self.lanes[0].source.as_deref() == Some(json) {
                self.lanes[0].engine.snapshot_static_worker()
            } else if self.lanes[0].source.is_none() {
                self.lanes[0].engine.snapshot_static_worker_matching(json)
            } else {
                None
            };
            if let Some(engine) = engine {
                // Cache the exact host spelling only after canonical equality
                // proved the authoritative current source. Later camera/selection
                // forks of this revision avoid reparsing it.
                if self.lanes[0].source.is_none() {
                    self.lanes[0].source = Some(json.to_owned());
                }
                self.lanes[1].engine = engine;
                fork = true;
            }
        }
        let lane = &mut self.lanes[index];
        let engine = &mut lane.engine;
        let mut value = Value::Null;
        let mut bytes = Vec::new();
        let mut encoding = None;
        let mut cpu_frame_mode = None;
        let mut platform_font_payload = None;
        #[cfg(not(target_arch = "wasm32"))]
        let mut packet_timing = None;
        #[cfg(not(target_arch = "wasm32"))]
        let mut pack_pose = false;
        match method {
            "host_fonts_v1" => {
                if !args.is_empty() {
                    return Err("Invalid host font request".into());
                }
                bytes = engine.fonts.host_font_payload_json().into_bytes();
                encoding = Some("u8");
            }
            "host_platform_fonts_v1" => {
                if !args.is_empty() {
                    return Err("Invalid host platform font request".into());
                }
                let payload = engine.fonts.host_platform_font_payload_json();
                bytes = payload.json.into_bytes();
                encoding = Some("u8");
                // Bounded, content-free counts: the renderer records a dropped
                // face instead of truncating the host fallback set silently.
                platform_font_payload = Some(json!({
                    "faces": payload.faces,
                    "dropped": payload.dropped,
                    "bytes": payload.bytes,
                }));
            }
            "warm_resources" => (),
            "initialize" => engine.set_image_mips(
                args.first()
                    .and_then(Value::as_bool)
                    .ok_or("Expected mip flag")?,
            ),
            "load_document" => {
                lane.source = None;
                lane.reusable = false;
                if !fork {
                    engine.load_document(string(0)?)?;
                }
                #[cfg(not(target_arch = "wasm32"))]
                if lane.source_access.take().is_some() {
                    engine.invalidate_frame_scene_request();
                    engine.frame_scene.limit_retention(None);
                }
                lane.source = Some(string(0)?.to_owned());
                lane.reusable = true;
                lane.source_storage = false;
            }
            #[cfg(not(target_arch = "wasm32"))]
            "load_source_snapshot" => {
                if args.len() != 1 {
                    return Err("Invalid source snapshot request".into());
                }
                let (document, access) = source_snapshot::read(&args[0])?;
                value = access.summary();
                lane.source = None;
                lane.reusable = false;
                if let Some(document) = document {
                    engine.load_source_document(document)?;
                } else {
                    *engine = engine.cold_source_shell(access.settings(), access.encoded_srgb())?;
                }
                engine.invalidate_frame_scene_request();
                engine.frame_scene.limit_retention(None);
                lane.reusable = true;
                lane.source_storage = true;
                lane.source_access = Some(access);
            }
            "apply_document_patch_with_damage" => {
                lane.source = None;
                lane.reusable = false;
                let patch = if bitmap_rotation {
                    bitmap_rotation_patch(engine, string(0)?)?
                } else {
                    parse_document_patch_or_transforms(engine, string(0)?)?
                };
                let mut display_damage = None;
                let damage = engine.apply_document_patch_with_display_damage(
                    &patch,
                    analytic_display_scale.map(|scale| (scale, &mut display_damage)),
                )?;
                let response = if let Some(display_damage) = display_damage {
                    #[derive(serde::Serialize)]
                    struct DisplayDamage {
                        #[serde(flatten)]
                        damage: crate::dirty_region::PatchDamage,
                        #[serde(rename = "analyticDisplayDamage")]
                        display_damage: crate::dirty_region::AnalyticDisplayDamage,
                    }
                    serde_json::to_string(&DisplayDamage {
                        damage,
                        display_damage,
                    })
                } else {
                    serde_json::to_string(&damage)
                };
                value = json!(response.map_err(|e| e.to_string())?);
                lane.reusable = true;
            }
            "interaction_pose_damage" => {
                if index != 1 || string(0)?.len() > 65536 {
                    return Err("Invalid interaction transforms".into());
                }
                let transforms = serde_json::from_str(string(0)?)
                    .map_err(|e| format!("Invalid transforms: {e}"))?;
                let damage = engine.interaction_pose_damage(&transforms)?;
                value = json!(serde_json::to_string(&damage).map_err(|e| e.to_string())?);
            }
            "apply_interaction_transforms" => {
                if index != 1 || string(0)?.len() > 65536 {
                    return Err("Invalid interaction transforms".into());
                }
                lane.source = None;
                lane.reusable = false;
                let transforms = serde_json::from_str(string(0)?)
                    .map_err(|e| format!("Invalid transforms: {e}"))?;
                value = json!(engine.apply_interaction_transforms(&transforms)?);
            }
            #[cfg(not(target_arch = "wasm32"))]
            "source_hit" => {
                if index != 0 || args.len() != 1 {
                    return Err("Invalid source hit request".into());
                }
                let q: source_hit::Query = serde_json::from_value(args[0].clone())
                    .map_err(|_| "Invalid source hit query")?;
                if let Some(access) = lane.source_access.as_ref() {
                    if let Some(owner) = access.pick_engine(engine) {
                        if let (Some(doc), Some(authored)) =
                            (owner.doc.as_deref(), owner.authored_document())
                        {
                            value = source_hit::pick(doc, authored, &q)?;
                        }
                    }
                }
            }
            "compile_gpu_packet" => {
                #[cfg(not(target_arch = "wasm32"))]
                {
                    let _packet_scope = NativePacketScope::enter();
                    use std::time::Instant;
                    static PROFILE_PACKETS: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
                    let measured = index == 1
                        && *PROFILE_PACKETS.get_or_init(|| {
                            std::env::var("CORE_RENDER_DIAGNOSTICS").ok().as_deref()
                                == Some("detail")
                        });
                    let request = string(0)?;
                    bytes = if let Some(access) = lane.source_access.as_mut() {
                        access.compile(engine, request)?
                    } else if measured {
                        let start = Instant::now();
                        let mut geometry_ready = None;
                        let packet = engine.compile_gpu_packet_request_checked(request, |_| {
                            geometry_ready = Some(Instant::now());
                            Ok(())
                        })?;
                        let ready = geometry_ready.unwrap_or(start);
                        packet_timing = Some((
                            (ready - start).as_secs_f64() * 1000.0,
                            ready.elapsed().as_secs_f64() * 1000.0,
                        ));
                        packet
                    } else {
                        engine.compile_gpu_packet_request(request)?
                    };
                    pack_pose = index == 1 && engine.frame_scene.clipped_pose_transport();
                }
                #[cfg(target_arch = "wasm32")]
                {
                    bytes = engine.compile_gpu_packet_request(string(0)?)?;
                }
                encoding = Some("u8");
            }
            "render_region_png" => {
                bytes = engine.render_region_png_json(string(0)?)?;
                encoding = Some("u8");
            }
            "render_cpu_frame" | "render_linear" | "render_png" | "render_color_png" => {
                let mut request: Value =
                    serde_json::from_str(string(0)?).map_err(|e| e.to_string())?;
                let nested_split = request
                    .as_object_mut()
                    .and_then(|object| object.remove("gpuNestedSplit"));
                let interval = request
                    .as_object_mut()
                    .and_then(|object| object.remove("gpuSiblingInterval"));
                let color_png = if method == "render_color_png" {
                    Some(string(1)?)
                } else {
                    None
                };
                let rendered = if let Some(split) = nested_split {
                    if interval.is_some() {
                        return Err("Invalid nested split".into());
                    }
                    let (target, part, exclude_above) = Engine::parse_nested_split_json(&split)?;
                    let page = request
                        .get("pageId")
                        .and_then(|v| v.as_str())
                        .ok_or("Missing render page")?;
                    let mut scoped =
                        engine.snapshot_nested_split(page, &target, part, &exclude_above)?;
                    let options = scoped.parse_options(request)?;
                    encode_prepared_render(&mut scoped, method, &options, args.get(1), color_png)?
                } else if let Some(interval) = interval {
                    let interval = interval.as_object().ok_or("Invalid sibling interval")?;
                    if interval.len() != 5 {
                        return Err("Invalid sibling interval".into());
                    }
                    let parent = interval
                        .get("parent")
                        .and_then(|v| v.as_str())
                        .ok_or("Invalid sibling interval")?;
                    let start = usize::try_from(
                        interval
                            .get("start")
                            .and_then(|v| v.as_u64())
                            .ok_or("Invalid sibling interval")?,
                    )
                    .map_err(|_| "Invalid sibling interval")?;
                    let end = usize::try_from(
                        interval
                            .get("end")
                            .and_then(|v| v.as_u64())
                            .ok_or("Invalid sibling interval")?,
                    )
                    .map_err(|_| "Invalid sibling interval")?;
                    let paint_parent = interval
                        .get("paintParent")
                        .and_then(|v| v.as_bool())
                        .ok_or("Invalid sibling interval")?;
                    let clip_children = interval
                        .get("clipChildren")
                        .and_then(|v| v.as_bool())
                        .ok_or("Invalid sibling interval")?;
                    let page = request
                        .get("pageId")
                        .and_then(|v| v.as_str())
                        .ok_or("Missing render page")?;
                    let mut scoped = engine.snapshot_sibling_interval(
                        page,
                        parent,
                        start,
                        end,
                        paint_parent,
                        clip_children,
                    )?;
                    let options = scoped.parse_options(request)?;
                    encode_prepared_render(&mut scoped, method, &options, args.get(1), color_png)?
                } else {
                    let options = engine.parse_options(request)?;
                    encode_prepared_render(engine, method, &options, args.get(1), color_png)?
                };
                bytes = rendered.0;
                encoding = Some(rendered.1);
                if let Some(mode) = rendered.2 {
                    cpu_frame_mode = Some(mode);
                }
            }
            "stats" => {
                #[cfg_attr(target_arch = "wasm32", allow(unused_mut))]
                let mut stats = None;
                #[cfg(not(target_arch = "wasm32"))]
                if let Some(source) = &lane.source_access {
                    stats = source.stats_json();
                }
                value = json!(match stats {
                    Some(stats) => stats,
                    None => serde_json::to_string(engine.stats()).map_err(|e| e.to_string())?,
                });
            }
            "gpu_memory_breakdown" => {
                value = json!(
                    serde_json::to_string(&engine.gpu_memory_breakdown())
                        .map_err(|e| e.to_string())?
                )
            }
            _ => return Err("Unsupported native preparation method".into()),
        }
        if bytes.len() > 128 * 1024 * 1024 {
            return Err("Preparation response exceeds 128 MiB".into());
        }
        let settings = (source_load
            || matches!(
                method,
                "initialize" | "load_document" | "apply_document_patch_with_damage"
            ))
        .then(|| {
            #[cfg_attr(target_arch = "wasm32", allow(unused_mut))]
            let mut settings = engine.color_settings();
            #[cfg(not(target_arch = "wasm32"))]
            if let Some(source) = lane.source_access.as_ref().filter(|s| s.is_lazy()) {
                settings = source.settings();
            }
            serde_json::to_string(&settings).expect("validated color settings")
        });
        let mut metadata = json!({"value":value,"encoding":encoding,"documentFork":fork});
        if let Some(settings) = settings {
            metadata["settings"] = json!(settings);
        }
        if source_load
            || matches!(
                method,
                "initialize" | "load_document" | "apply_document_patch_with_damage"
            )
        {
            metadata["encodedSrgb"] = json!(engine.encoded_srgb_declaration());
        }
        if method.starts_with("compile_gpu") {
            metadata["compileStats"] = engine.gpu_compile_cache_stats();
            #[cfg(not(target_arch = "wasm32"))]
            if let Some((geometry, encode)) = packet_timing {
                metadata["compileStats"]["nativeGeometryMs"] = json!(geometry);
                metadata["compileStats"]["nativeEncodeMs"] = json!(encode);
            }
            #[cfg(not(target_arch = "wasm32"))]
            if let Some(access) = &lane.source_access {
                let mut stats = access.compile_stats();
                if let Some(cache) = stats.as_object_mut().and_then(|s| s.remove("cache")) {
                    metadata["compileStats"] = cache;
                }
                metadata["compileStats"]["sourceDemand"] = stats;
            }
        }
        #[cfg(not(target_arch = "wasm32"))]
        if pack_pose {
            metadata["packPose"] = json!(true);
        }
        if let Some(mode) = cpu_frame_mode {
            metadata["cpuFrameMode"] = json!(mode);
        }
        if let Some(report) = platform_font_payload {
            metadata["fontPayload"] = report;
        }
        if mutation {
            let receipt = if method == "load_document" || source_load || previous.is_some() {
                Some(self.mint(index, previous, method == "load_document" || source_load))
            } else {
                None
            };
            metadata["stateReceipt"] = json!(receipt);
        }
        Ok(Reply { metadata, bytes })
    }
}

#[derive(serde::Deserialize)]
struct CpuFrameDamage {
    full: bool,
    bounds: Option<[f64; 4]>,
    rects: Option<Vec<[f64; 4]>>,
}

fn encode_prepared_render(
    engine: &mut Engine,
    method: &str,
    options: &crate::RenderOptions,
    damage: Option<&Value>,
    color_png: Option<&str>,
) -> Result<(Vec<u8>, &'static str, Option<&'static str>), String> {
    Ok(match method {
        "render_cpu_frame" => {
            let (frame, mode) = render_cpu_frame(engine, options, damage)?;
            (frame, "u8", Some(mode))
        }
        "render_linear" => {
            let pixels = engine.render_linear(options)?;
            let mut bytes = Vec::with_capacity(pixels.len() * 16);
            crate::native_accel::extend_pixels_le_bytes(&mut bytes, &pixels);
            (bytes, "f32", None)
        }
        "render_png" => (engine.render_png(options)?, "u8", None),
        "render_color_png" => (
            engine.render_color_png(
                options,
                serde_json::from_str(color_png.ok_or("Missing color output")?)
                    .map_err(|e| e.to_string())?,
            )?,
            "u8",
            None,
        ),
        _ => (engine.render(options)?, "u8", None),
    })
}

fn render_cpu_frame(
    engine: &mut Engine,
    options: &crate::RenderOptions,
    damage: Option<&Value>,
) -> Result<(Vec<u8>, &'static str), String> {
    // A leading-edge tile rendered for an earlier camera is already exact.
    // Damage still has to repaint; a cached tile would hide that edit.
    if damage.is_none()
        && let Some((bytes, mode)) = engine.recall_pan_tile(options)
    {
        return Ok((bytes, mode));
    }
    let (bytes, mode, degraded) = render_cpu_frame_uncached(engine, options, damage)?;
    if damage.is_none() && !degraded {
        engine.remember_pan_tile(options, &bytes, mode);
    }
    Ok((bytes, mode))
}

fn render_cpu_frame_uncached(
    engine: &mut Engine,
    options: &crate::RenderOptions,
    damage: Option<&Value>,
) -> Result<(Vec<u8>, &'static str, bool), String> {
    // Reuse only exact-aligned analytic frames. Resampling tile pixels is not
    // an exact replacement for rasterising at the requested camera. This is
    // intentionally stricter than the older WASM route for animation/chrome.
    let aligned = options.raster_profile == crate::fidelity::RasterProfile::Analytic
        && options.width > 0
        && options.height > 0
        && options.width <= 8192
        && options.height <= 8192
        && u64::from(options.width) * u64::from(options.height) <= 8_388_608
        && (0.001..=crate::renderer::MAX_CANVAS_SAMPLE_SCALE).contains(&options.view.zoom)
        && options.view.zoom == crate::tile_stack::exact_bucket_scale(options.view.zoom)
        && options.view.x.fract() == 0.
        && options.view.y.fract() == 0.
        && options.pixel_preview.is_none()
        && options.animation.is_none()
        && !options.checkerboard
        && engine.color_settings().is_none();
    if !aligned {
        // Any intervening exact frame breaks the incremental-damage chain.
        // Never later restamp old tiles using just the most recent edit.
        if engine.tiled_renderer().is_some() {
            *engine.tiled_renderer_mut() = Default::default();
        }
        let (bytes, degraded) = engine.render_degradable(options)?;
        let mode = if degraded { "degraded-display" } else { "exact" };
        return Ok((bytes, mode, degraded));
    }
    engine.prepare_frame(options)?;
    engine.resolve_layout_for_page(&options.page_id)?;
    let instruction = engine.render_instruction_for(options)?;
    let previous = engine
        .tiled_renderer()
        .and_then(|r| r.rendered_instruction());
    let same_domain = previous.is_some_and(|p| p.shares_tile_domain(&instruction));
    let next_revision = previous
        .is_some_and(|p| p.content_revision.checked_add(1) == Some(instruction.content_revision));
    let damage: Option<CpuFrameDamage> = damage
        .filter(|v| !v.is_null())
        .map(|v| serde_json::from_value(v.clone()))
        .transpose()
        .map_err(|e| format!("Invalid CPU frame damage: {e}"))?;
    let rects = damage
        .filter(|d| !d.full)
        .map(|d| d.rects.unwrap_or_else(|| d.bounds.into_iter().collect()));
    if rects.as_ref().is_some_and(|rects| {
        rects
            .iter()
            .any(|r| r.iter().any(|v| !v.is_finite()) || r[2] < 0. || r[3] < 0.)
    }) {
        return Err("Invalid CPU frame damage bounds".into());
    }
    let bounded = if same_domain && next_revision {
        rects.as_deref()
    } else {
        None
    };
    let frame = match engine.render_tiled_frame(options, bounded) {
        Ok(frame) => frame,
        Err(error) if crate::renderer::display_pressure(&error) => {
            // Do not publish partial tile residency after a failed exact pass.
            // The same bounded display fallback already owns non-aligned views.
            *engine.tiled_renderer_mut() = Default::default();
            let (bytes, degraded) = engine.render_degradable(options)?;
            let mode = if degraded { "degraded-display" } else { "exact" };
            return Ok((bytes, mode, degraded));
        }
        Err(error) => return Err(error),
    };
    let mode = if frame.exact_viewport {
        "exact"
    } else {
        "tiled-exact-aligned"
    };
    Ok((frame.rgba, mode, false))
}

#[cfg(test)]
#[path = "../tests/support/frame_scene.rs"]
mod frame_scene;
#[cfg(test)]
#[path = "preparation_protocol_source.rs"]
mod preparation_protocol_source;

#[cfg(test)]
mod tests;
