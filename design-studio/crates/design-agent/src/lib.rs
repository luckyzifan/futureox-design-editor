//! Futureox page-agent core. Tokio runs the streaming LLM engine, cross-provider
//! fallback routing, outbound secret privacy redaction/restoration, local usage
//! & cost ledger, provider probes, preset catalog, and CC Switch reads without
//! blocking the Electron main thread.

mod assistant;
mod ccswitch;
mod compact;
mod items;
mod operations;
pub mod presets;
pub mod privacy;
mod providers;
pub mod router;
mod skills;
pub mod stream;
mod turn;
pub mod usage;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Duration;

use axum::{
    extract::{DefaultBodyLimit, State},
    response::{
        sse::{KeepAlive, Sse},
        IntoResponse, Response,
    },
    routing::{get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::{mpsc, RwLock};

pub use ccswitch::SwitchSnapshot as CcSwitchSnapshot;
pub use items::TurnItem;
pub use operations::{DesignContext, Operation};
pub use presets::{provider_presets, PresetCategory, PresetModel, ProviderPreset, ProviderQuirks};
pub use privacy::{PrivacyAction, PrivacyConfig, PrivacyConfigView, PrivacyHit};
pub use providers::{FetchedModel, ProbeRequest, ProbeResponse, Provider, ProviderKind, ProviderView, Wire};
pub use router::{CooldownInfo, CooldownTracker, GatewayConfig, GatewayConfigView};
pub use skills::SkillId;
pub use stream::{
    ChatMessage, ChatStreamRequest, ImageAttachment, SseChannelStream, StreamEvent, StreamToolCall,
    StreamUsage, ToolSpec,
};
pub use usage::{UsageBucket, UsageCallRecord, UsageLedger, UsageSummary};

use providers::ProviderSet;
use turn::run_turn;

/// Host-owned hard upper bound on retained in-memory agent sessions.
/// Oldest least-recently-used sessions are evicted when inserting past this cap.
pub const MAX_SESSIONS: usize = 64;

#[derive(Debug)]
struct SessionEntry {
    items: Vec<TurnItem>,
    last_used: u64,
}

#[derive(Debug)]
struct SessionStore {
    max_sessions: usize,
    tick: u64,
    entries: HashMap<String, SessionEntry>,
}

impl SessionStore {
    fn new(max_sessions: usize) -> Self {
        Self {
            max_sessions: max_sessions.max(1),
            tick: 0,
            entries: HashMap::new(),
        }
    }

    fn next_tick(&mut self) -> u64 {
        self.tick = self.tick.saturating_add(1);
        self.tick
    }

    fn get_and_touch(&mut self, session_id: &str) -> Option<Vec<TurnItem>> {
        let tick = self.next_tick();
        let entry = self.entries.get_mut(session_id)?;
        entry.last_used = tick;
        Some(entry.items.clone())
    }

    fn insert(&mut self, session_id: String, items: Vec<TurnItem>) {
        let tick = self.next_tick();
        if let Some(entry) = self.entries.get_mut(&session_id) {
            entry.items = items;
            entry.last_used = tick;
            return;
        }
        while self.entries.len() >= self.max_sessions {
            let Some(oldest_key) = self
                .entries
                .iter()
                .min_by_key(|(_, entry)| entry.last_used)
                .map(|(k, _)| k.clone())
            else {
                break;
            };
            self.entries.remove(&oldest_key);
        }
        self.entries.insert(session_id, SessionEntry { items, last_used: tick });
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.entries.len()
    }

    #[cfg(test)]
    fn contains(&self, session_id: &str) -> bool {
        self.entries.contains_key(session_id)
    }
}

type CancelMap = Arc<StdMutex<HashMap<String, Arc<AtomicBool>>>>;

/// RAII guard that deterministically removes a session's cancel flag when the
/// request completes, is cancelled/dropped on client disconnect, or unwinds.
/// Identity checks (`Arc::ptr_eq`) ensure a late drop never removes a newer
/// concurrent request's token for the same `session_id`.
struct CancelGuard {
    cancels: CancelMap,
    session_id: String,
    token: Arc<AtomicBool>,
}

impl CancelGuard {
    fn register(cancels: &CancelMap, session_id: String, token: Arc<AtomicBool>) -> Self {
        let mut map = cancels.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        map.insert(session_id.clone(), Arc::clone(&token));
        Self {
            cancels: Arc::clone(cancels),
            session_id,
            token,
        }
    }
}

impl Drop for CancelGuard {
    fn drop(&mut self) {
        let mut map = self.cancels.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        if map
            .get(&self.session_id)
            .is_some_and(|existing| Arc::ptr_eq(existing, &self.token))
        {
            map.remove(&self.session_id);
        }
    }
}

#[derive(Clone)]
pub struct AgentCore {
    inner: Arc<Inner>,
}

struct Inner {
    providers: RwLock<ProviderSet>,
    sessions: RwLock<SessionStore>,
    cancels: CancelMap,
    config: RwLock<GatewayConfig>,
    cooldowns: Arc<RwLock<CooldownTracker>>,
    usage: Arc<RwLock<UsageLedger>>,
    privacy_salt: u64,
    http: reqwest::Client,
    stream_http: reqwest::Client,
}

#[derive(Debug, Deserialize)]
pub struct TurnRequest {
    pub session_id: String,
    pub message: String,
    #[serde(default)]
    pub history: Vec<String>,
    #[serde(default)]
    pub context: DesignContext,
    /// When true, run the local rule template instead of the configured provider.
    #[serde(default)]
    pub use_local_rules: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnResponse {
    pub session_id: String,
    pub skills: Vec<String>,
    pub items: Vec<TurnItem>,
    pub operations: Vec<Operation>,
    pub mutation_id: String,
    pub assistant: String,
    pub target_page_id: String,
    pub summary: String,
    /// Document identity captured with the request. Callers must apply with these fences.
    pub document_id: String,
    pub session: u64,
    pub revision: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub failure: Option<crate::assistant::ProviderFailure>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ModelsFetchRequest {
    #[serde(default)]
    provider_id: Option<String>,
    #[serde(default)]
    base_url: Option<String>,
    #[serde(default)]
    secret: Option<String>,
    #[serde(default)]
    wire: Option<Wire>,
    #[serde(default)]
    full_url: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PrivacyTestRequest {
    text: String,
    #[serde(default)]
    config: Option<PrivacyConfig>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UsageHydrateRequest {
    records: Vec<UsageCallRecord>,
}

fn build_clients() -> (reqwest::Client, reqwest::Client) {
    let http = reqwest::Client::builder()
        .timeout(Duration::from_secs(45))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());
    let stream_http = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());
    (http, stream_http)
}

fn fresh_salt() -> u64 {
    let bytes = uuid::Uuid::new_v4();
    let raw = bytes.as_bytes();
    u64::from_le_bytes([raw[0], raw[1], raw[2], raw[3], raw[4], raw[5], raw[6], raw[7]])
}

impl AgentCore {
    pub fn from_providers(set: ProviderSet) -> Self {
        Self::from_providers_with_max_sessions(set, MAX_SESSIONS)
    }

    pub fn from_providers_with_max_sessions(set: ProviderSet, max_sessions: usize) -> Self {
        let (http, stream_http) = build_clients();
        Self {
            inner: Arc::new(Inner {
                providers: RwLock::new(set),
                sessions: RwLock::new(SessionStore::new(max_sessions)),
                cancels: Arc::new(StdMutex::new(HashMap::new())),
                config: RwLock::new(GatewayConfig::default()),
                cooldowns: Arc::new(RwLock::new(CooldownTracker::default())),
                usage: Arc::new(RwLock::new(UsageLedger::default())),
                privacy_salt: fresh_salt(),
                http,
                stream_http,
            }),
        }
    }

    pub fn from_env() -> Self {
        Self::from_providers(ProviderSet::from_env())
    }

    pub fn router(self) -> Router {
        let standard = Router::new()
            .route("/health", get(health))
            .route("/v1/turn", post(turn_handler))
            .route("/v1/cancel", post(cancel_handler))
            .route("/v1/presets", get(list_presets))
            .route("/v1/providers", get(list_providers).post(upsert_provider))
            .route("/v1/providers/activate", post(activate_provider))
            .route("/v1/providers/remove", post(remove_provider))
            .route("/v1/providers/probe", post(probe_provider))
            .route("/v1/providers/models", post(fetch_models_handler))
            .route("/v1/config", get(get_config).post(update_config))
            .route("/v1/privacy/test", post(test_privacy))
            .route("/v1/usage", get(get_usage))
            .route("/v1/usage/reset", post(reset_usage))
            .route("/v1/usage/hydrate", post(hydrate_usage))
            .route("/v1/ccswitch", get(ccswitch_handler))
            .layer(DefaultBodyLimit::max(2 * 1024 * 1024));

        let streaming = Router::new()
            .route("/v1/chat/stream", post(chat_stream_handler))
            .layer(DefaultBodyLimit::max(16 * 1024 * 1024));

        standard.merge(streaming).with_state(self)
    }

    pub async fn turn(&self, request: TurnRequest) -> Result<TurnResponse, String> {
        if !valid_session(&request.session_id) {
            return Err("session id must be 1–64 letters, numbers, - or _".into());
        }
        let provider = self.inner.providers.read().await.active().cloned().ok_or("no active provider")?;
        let prior = self
            .inner
            .sessions
            .write()
            .await
            .get_and_touch(&request.session_id)
            .unwrap_or_default();
        let earlier = if prior.is_empty() {
            request.history.join("\n")
        } else {
            prior
                .iter()
                .filter_map(|item| match item {
                    TurnItem::UserMessage { text, .. } => Some(text.as_str()),
                    _ => None,
                })
                .collect::<Vec<_>>()
                .join("\n")
        };
        let cancel = turn::new_cancel();
        let _cancel_guard = CancelGuard::register(&self.inner.cancels, request.session_id.clone(), Arc::clone(&cancel));
        let outcome = run_turn(&self.inner.http, &provider, &request.message, &earlier, &request.context, &prior, &cancel, request.use_local_rules).await;
        drop(_cancel_guard);
        let outcome = outcome?;
        let new_items = outcome.items[prior.len()..].to_vec();
        let stored = compact::compact_session(outcome.items);
        self.inner.sessions.write().await.insert(request.session_id.clone(), stored);
        Ok(TurnResponse {
            session_id: request.session_id,
            skills: outcome.skills.iter().map(|skill| skill.as_str().to_string()).collect(),
            items: new_items,
            operations: outcome.operations,
            mutation_id: format!("agent-{}", uuid::Uuid::new_v4().simple()),
            assistant: outcome.assistant,
            target_page_id: outcome.target_page_id,
            summary: outcome.summary,
            document_id: request.context.document_id,
            session: request.context.session,
            revision: request.context.revision,
            failure: outcome.failure,
        })
    }

    pub async fn cancel(&self, session_id: &str) {
        let map = self
            .inner
            .cancels
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(flag) = map.get(session_id) {
            flag.store(true, Ordering::Relaxed);
        }
    }
}

fn valid_session(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_')
}

fn health_body(set: &providers::ProviderSet) -> Value {
    let (mode, label) = providers::availability(set);
    json!({
        "ok": true,
        "service": "futureox-design-agent",
        "pid": std::process::id(),
        "skills": skills::default_skills().iter().map(|skill| skill.as_str()).collect::<Vec<_>>(),
        "mode": mode,
        "active": set.active,
        "label": label,
        "streaming": true,
        "protocols": ["openai_chat", "openai_responses", "anthropic", "gemini"],
    })
}

async fn health(State(core): State<AgentCore>) -> Json<Value> {
    let set = core.inner.providers.read().await;
    Json(health_body(&set))
}

async fn list_presets() -> Json<Value> {
    Json(json!({ "presets": presets::provider_presets() }))
}

async fn turn_handler(State(core): State<AgentCore>, Json(request): Json<TurnRequest>) -> Result<Json<TurnResponse>, ApiError> {
    core.turn(request).await.map(Json).map_err(ApiError)
}

async fn chat_stream_handler(
    State(core): State<AgentCore>,
    Json(request): Json<ChatStreamRequest>,
) -> Result<Response, ApiError> {
    if !valid_session(&request.session_id) {
        return Err(ApiError("session id must be 1–64 letters, numbers, - or _".into()));
    }
    let config = core.inner.config.read().await.clone();
    let (candidates, known_secrets) = {
        let set = core.inner.providers.read().await;
        let cd = core.inner.cooldowns.read().await;
        let candidates = router::resolve_candidates(&set, request.provider_id.as_deref(), &config, &cd);
        let mut secrets = Vec::new();
        for p in &set.items {
            for s in p.effective_secrets() {
                if s.len() >= 8 {
                    secrets.push(s);
                }
            }
        }
        (candidates, secrets)
    };
    if candidates.is_empty() {
        return Err(ApiError("no active provider".into()));
    }
    let cancel = turn::new_cancel();
    let session_id = request.session_id.clone();
    let cancel_guard = CancelGuard::register(&core.inner.cancels, session_id, Arc::clone(&cancel));
    let (tx, rx) = mpsc::channel(64);
    let http = core.inner.stream_http.clone();
    let cooldowns = Arc::clone(&core.inner.cooldowns);
    let usage = Arc::clone(&core.inner.usage);
    let salt = core.inner.privacy_salt;
    tokio::spawn(async move {
        let _guard = cancel_guard;
        stream::run_routed_stream_step(
            http,
            candidates,
            request,
            cancel,
            ccswitch::default_db(),
            config,
            known_secrets,
            salt,
            cooldowns,
            usage,
            tx,
        )
        .await;
    });
    Ok(Sse::new(SseChannelStream::new(rx))
        .keep_alive(KeepAlive::new().interval(Duration::from_secs(15)))
        .into_response())
}

async fn cancel_handler(State(core): State<AgentCore>, Json(body): Json<Value>) -> Json<Value> {
    if let Some(id) = body.get("sessionId").and_then(Value::as_str) {
        core.cancel(id).await;
    }
    Json(json!({ "ok": true }))
}

async fn list_providers(State(core): State<AgentCore>) -> Json<Value> {
    let set = core.inner.providers.read().await;
    let (mode, label) = providers::availability(&set);
    let views = set.views();
    Json(json!({ "providers": views, "mode": mode, "label": label }))
}

async fn upsert_provider(State(core): State<AgentCore>, Json(provider): Json<Provider>) -> Result<Json<Value>, ApiError> {
    core.inner.providers.write().await.upsert(provider).map_err(ApiError)?;
    Ok(Json(json!({ "ok": true })))
}

async fn activate_provider(State(core): State<AgentCore>, Json(body): Json<Value>) -> Result<Json<Value>, ApiError> {
    let id = body.get("id").and_then(Value::as_str).unwrap_or("");
    let profile = body.get("profile_id").and_then(Value::as_str).unwrap_or("");
    core.inner.providers.write().await.activate_with_profile(id, profile).map_err(ApiError)?;
    Ok(Json(json!({ "ok": true })))
}

async fn remove_provider(State(core): State<AgentCore>, Json(body): Json<Value>) -> Result<Json<Value>, ApiError> {
    let id = body.get("id").and_then(Value::as_str).unwrap_or("");
    let mut providers = core.inner.providers.write().await;
    let active = providers.remove(id).map_err(ApiError)?;
    Ok(Json(json!({ "ok": true, "active": active })))
}

async fn probe_provider(State(core): State<AgentCore>, Json(req): Json<ProbeRequest>) -> Json<ProbeResponse> {
    let fallback = {
        let set = core.inner.providers.read().await;
        req.provider_id.as_deref().and_then(|id| set.get(id)).cloned()
    };
    let result = providers::probe_endpoint(&core.inner.http, &req, fallback.as_ref()).await;
    Json(result)
}

async fn fetch_models_handler(State(core): State<AgentCore>, Json(req): Json<ModelsFetchRequest>) -> Result<Json<Value>, ApiError> {
    let saved = {
        let set = core.inner.providers.read().await;
        req.provider_id.as_deref().and_then(|id| set.get(id)).cloned()
    };
    let wire = req.wire.or_else(|| saved.as_ref().map(|p| p.wire)).unwrap_or(Wire::OpenaiChat);
    let base = req
        .base_url
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| saved.as_ref().map(|p| p.base_for_wire(wire)))
        .unwrap_or("");
    let secret = req
        .secret
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| saved.as_ref().map(|p| p.secret.as_str()))
        .unwrap_or("");
    let full_url = req.full_url || saved.as_ref().is_some_and(|p| p.full_url);
    let models = providers::fetch_upstream_models(&core.inner.http, wire, base, secret, full_url)
        .await
        .map_err(ApiError)?;
    Ok(Json(json!({ "models": models })))
}

async fn get_config(State(core): State<AgentCore>) -> Json<GatewayConfigView> {
    let cfg = core.inner.config.read().await;
    let cd = core.inner.cooldowns.read().await;
    Json(GatewayConfigView {
        auto_fallback: cfg.auto_fallback,
        fallback_order: cfg.fallback_order.clone(),
        cooldown_secs: cfg.cooldown_secs,
        default_permission_mode: cfg.default_permission_mode.clone(),
        auto_compact_tokens: cfg.auto_compact_tokens,
        privacy: cfg.privacy.view(),
        cooldowns: cd.active_list(),
    })
}

async fn update_config(State(core): State<AgentCore>, Json(mut next): Json<GatewayConfig>) -> Json<GatewayConfigView> {
    next.cooldown_secs = next.cooldown_secs.min(3600);
    next.auto_compact_tokens = next.auto_compact_tokens.clamp(4_000, 500_000);
    if !matches!(next.default_permission_mode.as_str(), "auto" | "ask" | "plan") {
        next.default_permission_mode = "auto".into();
    }
    let mut guard = core.inner.config.write().await;
    if next.privacy.custom_secrets.is_empty() && !guard.privacy.custom_secrets.is_empty() {
        next.privacy.custom_secrets = guard.privacy.custom_secrets.clone();
    }
    *guard = next;
    let cd = core.inner.cooldowns.read().await;
    Json(GatewayConfigView {
        auto_fallback: guard.auto_fallback,
        fallback_order: guard.fallback_order.clone(),
        cooldown_secs: guard.cooldown_secs,
        default_permission_mode: guard.default_permission_mode.clone(),
        auto_compact_tokens: guard.auto_compact_tokens,
        privacy: guard.privacy.view(),
        cooldowns: cd.active_list(),
    })
}

async fn test_privacy(State(core): State<AgentCore>, Json(req): Json<PrivacyTestRequest>) -> Json<Value> {
    let cfg = match req.config {
        Some(c) => c,
        None => core.inner.config.read().await.privacy.clone(),
    };
    let out = privacy::mask_text(&req.text, &cfg, &[], core.inner.privacy_salt);
    Json(json!({
        "maskedText": out.text,
        "hits": out.hits,
        "blockedKinds": out.blocked_kinds,
    }))
}

async fn get_usage(State(core): State<AgentCore>) -> Json<Value> {
    let ledger = core.inner.usage.read().await;
    Json(json!({
        "summary": ledger.summary(),
        "records": ledger.all_records(),
    }))
}

async fn reset_usage(State(core): State<AgentCore>) -> Json<Value> {
    core.inner.usage.write().await.clear();
    Json(json!({ "ok": true }))
}

async fn hydrate_usage(State(core): State<AgentCore>, Json(req): Json<UsageHydrateRequest>) -> Json<Value> {
    core.inner.usage.write().await.hydrate(req.records);
    Json(json!({ "ok": true }))
}

async fn ccswitch_handler() -> Json<CcSwitchSnapshot> {
    Json(ccswitch::load_catalog(&ccswitch::default_db()).await.snapshot())
}

struct ApiError(String);
impl axum::response::IntoResponse for ApiError {
    fn into_response(self) -> axum::response::Response {
        (axum::http::StatusCode::BAD_REQUEST, Json(json!({ "error": self.0 }))).into_response()
    }
}

pub fn bind_failure(bind: &str, error: &std::io::Error) -> String {
    if error.kind() == std::io::ErrorKind::AddrInUse {
        format!("AGENT_PORT {bind} {error}")
    } else {
        format!("AGENT_BIND {bind} {error}")
    }
}

pub async fn serve(bind: &str) -> Result<(), String> {
    serve_with_stdin_watch(bind, false).await
}

pub async fn serve_with_stdin_watch(bind: &str, watch_stdin: bool) -> Result<(), String> {
    if !watch_stdin {
        return serve_until(bind, std::future::pending()).await;
    }
    let (tx, rx) = tokio::sync::oneshot::channel::<()>();
    // When Electron holds the write end of stdin open, a normal shutdown or a
    // hard Task Manager / crash termination closes the pipe immediately in the
    // OS kernel, producing EOF here so no orphan process holds port 3927.
    std::thread::Builder::new()
        .name("design-agent-stdin-watch".into())
        .spawn(move || {
            use std::io::Read as _;
            let mut stdin = std::io::stdin().lock();
            let mut buf = [0u8; 64];
            loop {
                match stdin.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => continue,
                }
            }
            let _ = tx.send(());
            // Ensure an open SSE keep-alive cannot trap the exiting orphan.
            std::thread::sleep(std::time::Duration::from_millis(500));
            std::process::exit(0);
        })
        .map_err(|error| format!("AGENT_WATCH {error}"))?;
    serve_until(bind, async move {
        let _ = rx.await;
    })
    .await
}

pub async fn serve_until<F>(bind: &str, shutdown: F) -> Result<(), String>
where
    F: std::future::Future<Output = ()> + Send + 'static,
{
    if !(bind.starts_with("127.0.0.1:") || bind.starts_with("localhost:")) {
        return Err("the agent only binds to loopback".into());
    }
    let listener = tokio::net::TcpListener::bind(bind).await.map_err(|error| bind_failure(bind, &error))?;
    let core = AgentCore::from_env();
    axum::serve(listener, core.router())
        .with_graceful_shutdown(shutdown)
        .await
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod session_tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    fn provider(kind: ProviderKind, wire: Wire, base: String) -> Provider {
        Provider {
            id: "remote".into(),
            name: "remote".into(),
            kind,
            base_url: base,
            secret: "secret".into(),
            model: "m".into(),
            wire,
            profile_id: String::new(),
            ..Provider::default()
        }
    }

    async fn serve_script(wire: Wire, bodies: Arc<Mutex<Vec<Value>>>) -> String {
        let recorded = bodies.clone();
        let app = Router::new()
            .route(
                "/v1/chat/completions",
                post(move |Json(body): Json<Value>| {
                    let recorded = recorded.clone();
                    async move {
                        recorded.lock().expect("bodies").push(body);
                        axum::Json(scripted_openai(&recorded))
                    }
                }),
            )
            .route(
                "/v1/messages",
                post(move |Json(body): Json<Value>| {
                    let recorded = bodies.clone();
                    async move {
                        recorded.lock().expect("bodies").push(body);
                        axum::Json(scripted_anthropic(&recorded))
                    }
                }),
            );
        let _ = wire;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        format!("http://{address}/v1")
    }

    fn scripted_openai(bodies: &Arc<Mutex<Vec<Value>>>) -> Value {
        let n = bodies.lock().expect("bodies").len();
        if n == 1 {
            json!({ "choices": [{ "message": { "role": "assistant", "content": "我来读这一页。", "tool_calls": [{
                "id": "call_hist_1", "type": "function",
                "function": { "name": "design_agent_read", "arguments": "{}" }
            }] } }] })
        } else {
            json!({ "choices": [{ "message": { "role": "assistant", "content": "沿用上一轮。", "tool_calls": [] } }] })
        }
    }

    fn scripted_anthropic(bodies: &Arc<Mutex<Vec<Value>>>) -> Value {
        let n = bodies.lock().expect("bodies").len();
        if n == 1 {
            json!({ "content": [
                { "type": "text", "text": "我来读这一页。" },
                { "type": "tool_use", "id": "toolu_hist_1", "name": "design_agent_read", "input": {} }
            ] })
        } else {
            json!({ "content": [{ "type": "text", "text": "沿用上一轮。" }] })
        }
    }

    async fn two_turns(kind: ProviderKind, wire: Wire) -> Vec<Value> {
        let bodies = Arc::new(Mutex::new(Vec::new()));
        let base = serve_script(wire, bodies.clone()).await;
        let core = AgentCore::from_providers(ProviderSet { items: vec![provider(kind, wire, base)], active: "remote".into() });
        let first = TurnRequest {
            session_id: "sess-history".into(),
            message: "先做咖啡页，标题秋日特惠".into(),
            history: vec![],
            context: DesignContext::default(),
            use_local_rules: false,
        };
        core.turn(first).await.expect("first turn");
        let second = TurnRequest {
            session_id: "sess-history".into(),
            message: "把标题改成暖季菜单".into(),
            history: vec![],
            context: DesignContext {
                current_page_id: "page-1".into(),
                target_page_id: Some("page-1".into()),
                pages: vec![operations::PageRef { id: "page-1".into(), name: "秋日特惠".into() }],
                nodes: vec![operations::NodeRef {
                    id: "title".into(),
                    page_id: "page-1".into(),
                    parent_id: None,
                    name: "标题".into(),
                    kind: "text".into(),
                    x: 0.0,
                    y: 0.0,
                    width: 80.0,
                    height: 40.0,
                    text: Some("秋日特惠".into()),
                    fill: None,
                    stroke: None,
                    stroke_width: None,
                    stroke_align: None,
                    stroke_cap: None,
                    stroke_join: None,
                    stroke_dash: None,
                    opacity: None,
                    corner_radius: None,
                    font_size: Some(32.0),
                    font_id: Some("sans".into()),
                }],
                selection: vec!["title".into()],
                ..DesignContext::default()
            },
            use_local_rules: false,
        };
        core.turn(second).await.expect("second turn");
        bodies.lock().expect("bodies").clone()
    }

    #[tokio::test]
    async fn openai_follow_up_sends_the_whole_conversation_and_the_tool_call_id() {
        let bodies = two_turns(ProviderKind::Api, Wire::OpenaiChat).await;
        assert!(bodies.len() >= 3, "{}", bodies.len());
        let follow_up = bodies[1].to_string();
        assert!(follow_up.contains("先做咖啡页"));
        assert!(follow_up.contains("\"tool_call_id\":\"call_hist_1\""), "{follow_up}");
        assert!(follow_up.contains("\"id\":\"call_hist_1\""));
        let later = bodies[2].to_string();
        assert!(later.contains("先做咖啡页"), "{later}");
        assert!(later.contains("把标题改成暖季菜单"));
        assert!(later.contains("call_hist_1"));
    }

    #[tokio::test]
    async fn anthropic_follow_up_sends_tool_use_history() {
        let bodies = two_turns(ProviderKind::TokenPlan, Wire::Anthropic).await;
        assert!(bodies.len() >= 3, "{}", bodies.len());
        let follow_up = bodies[1].to_string();
        assert!(follow_up.contains("先做咖啡页"));
        assert!(follow_up.contains("\"tool_use_id\":\"toolu_hist_1\""), "{follow_up}");
        assert!(follow_up.contains("\"type\":\"tool_use\""));
        let later = bodies[2].to_string();
        assert!(later.contains("先做咖啡页") && later.contains("把标题改成暖季菜单"), "{later}");
        assert!(later.contains("toolu_hist_1"));
    }

    #[tokio::test]
    async fn routed_stream_falls_back_across_providers_masks_secrets_and_records_usage() {
        // Primary fails with 429; secondary echoes the user prompt back (so we verify privacy mask + restore!)
        let upstream_seen = Arc::new(Mutex::new(String::new()));
        let seen_clone = upstream_seen.clone();

        let primary_app = Router::new().route(
            "/v1/chat/completions",
            post(|| async { (axum::http::StatusCode::TOO_MANY_REQUESTS, r#"{"error":{"message":"rate limit"}}"#) }),
        );
        let backup_app = Router::new().route(
            "/v1/chat/completions",
            post(move |Json(body): Json<Value>| {
                let seen_clone = seen_clone.clone();
                async move {
                    let user_text = body.pointer("/messages/1/content").and_then(Value::as_str).unwrap_or("").to_string();
                    *seen_clone.lock().unwrap() = user_text.clone();
                    let sse = format!(
                        "data: {{\"choices\":[{{\"delta\":{{\"content\":\"Echo: {}\"}}}}]}}\n\ndata: {{\"usage\":{{\"prompt_tokens\":60,\"completion_tokens\":20,\"total_tokens\":80}}}}\n\ndata: [DONE]\n\n",
                        user_text.replace('"', "\\\"")
                    );
                    (axum::http::StatusCode::OK, [(axum::http::header::CONTENT_TYPE, "text/event-stream")], sse)
                }
            }),
        );

        let l1 = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let a1 = l1.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(l1, primary_app).await.unwrap() });
        let l2 = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let a2 = l2.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(l2, backup_app).await.unwrap() });

        let core = AgentCore::from_providers(ProviderSet {
            items: vec![
                Provider { id: "p1".into(), name: "Primary".into(), kind: ProviderKind::Api, base_url: format!("http://{a1}/v1"), secret: "k1".into(), model: "gpt-4.1".into(), wire: Wire::OpenaiChat, ..Provider::default() },
                Provider { id: "p2".into(), name: "Backup".into(), kind: ProviderKind::TokenPlan, base_url: format!("http://{a2}/v1"), secret: "k2".into(), model: "glm-5.3".into(), wire: Wire::OpenaiChat, coding_plan: true, ..Provider::default() },
            ],
            active: "p1".into(),
        });
        {
            let mut cfg = core.inner.config.write().await;
            cfg.auto_fallback = true;
            cfg.fallback_order = vec!["p2".into()];
            // Force privacy active even on loopback test server
            cfg.privacy.skip_localhost = false;
        }

        let agent_l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let agent_addr = agent_l.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(agent_l, core.router()).await.unwrap() });

        let raw_secret = "sk-ant-api03-supersecretvalue987654321";
        let resp = reqwest::Client::new()
            .post(format!("http://{agent_addr}/v1/chat/stream"))
            .json(&json!({
                "sessionId": "fb-1",
                "system": "sys",
                "messages": [{ "role": "user", "content": format!("check {raw_secret}") }],
                "tools": []
            }))
            .send()
            .await
            .unwrap();
        assert!(resp.status().is_success());
        let body = resp.text().await.unwrap();
        // Upstream must NEVER see raw secret!
        let sent_upstream = upstream_seen.lock().unwrap().clone();
        assert!(!sent_upstream.contains(raw_secret), "upstream saw plaintext secret: {sent_upstream}");
        assert!(sent_upstream.contains("{{API_KEY_"), "upstream did not receive placeholder: {sent_upstream}");
        // Client stream MUST have restored original value AND reported fallback_from Primary!
        assert!(body.contains(raw_secret), "client stream did not restore secret: {body}");
        assert!(body.contains("\"fallback_from\":\"Primary\""), "{body}");
        assert!(body.contains("\"redacted_count\":1"), "{body}");

        // Usage ledger must have recorded both primary failure and backup success
        let usage: Value = reqwest::Client::new()
            .get(format!("http://{agent_addr}/v1/usage"))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(usage.pointer("/summary/totalCalls").and_then(Value::as_u64), Some(2));
        assert_eq!(usage.pointer("/summary/okCalls").and_then(Value::as_u64), Some(1));
        assert_eq!(usage.pointer("/summary/codingPlanCalls").and_then(Value::as_u64), Some(1));
        assert_eq!(usage.pointer("/summary/redactedTotal").and_then(Value::as_u64), Some(2));
    }

    #[test]
    fn health_names_local_mode_when_no_external_secret_is_active() {
        let set = providers::ProviderSet { items: vec![providers::local_provider()], active: "local".into() };
        let body = health_body(&set);
        assert_eq!(body["ok"], true);
        assert_eq!(body["service"], "futureox-design-agent");
        assert_eq!(body["mode"], "local");
        assert_eq!(body["label"], "本机模式");
        assert_eq!(body["active"], "local");
        assert_eq!(body["streaming"], true);
        assert!(body["skills"].as_array().unwrap().iter().any(|skill| skill == "one-click-generate"));
        let denied = std::io::Error::new(std::io::ErrorKind::PermissionDenied, "denied");
        assert!(bind_failure("127.0.0.1:1", &denied).starts_with("AGENT_BIND 127.0.0.1:1 "));
    }

    #[tokio::test]
    async fn a_taken_loopback_port_is_reported_as_agent_port() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let error = serve(&format!("127.0.0.1:{port}")).await.expect_err("taken port");
        assert!(error.starts_with(&format!("AGENT_PORT 127.0.0.1:{port} ")), "{error}");
    }

    #[tokio::test]
    async fn issue_2037_serve_until_gracefully_releases_port_on_shutdown() {
        let probe = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = probe.local_addr().unwrap().port();
        drop(probe);
        let (tx, rx) = tokio::sync::oneshot::channel::<()>();
        let addr = format!("127.0.0.1:{port}");
        let server = tokio::spawn(async move {
            serve_until(&addr, async move {
                let _ = rx.await;
            })
            .await
        });
        // Give the server a brief moment to bind, then trigger graceful shutdown.
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        let _ = tx.send(());
        let outcome = tokio::time::timeout(std::time::Duration::from_secs(2), server)
            .await
            .expect("server exits promptly")
            .expect("task join");
        assert!(outcome.is_ok(), "unexpected server error: {outcome:?}");
        // Port must be immediately bindable again once shutdown finishes.
        let rebound = tokio::net::TcpListener::bind(format!("127.0.0.1:{port}")).await;
        assert!(rebound.is_ok(), "port remained occupied after graceful shutdown");
    }

    #[tokio::test]
    async fn issue_2169_sessions_enforce_bounded_lru_eviction() {
        let set = providers::ProviderSet { items: vec![providers::local_provider()], active: "local".into() };
        let core = AgentCore::from_providers_with_max_sessions(set, 2);

        let run_local = |session_id: &str, msg: &str| TurnRequest {
            session_id: session_id.into(),
            message: msg.into(),
            history: vec![],
            context: DesignContext::default(),
            use_local_rules: true,
        };

        core.turn(run_local("s1", "hello 1")).await.expect("s1");
        core.turn(run_local("s2", "hello 2")).await.expect("s2");
        // Touch s1 so s2 becomes the least-recently-used session.
        core.turn(run_local("s1", "hello 1 again")).await.expect("s1 touch");
        core.turn(run_local("s3", "hello 3")).await.expect("s3");

        let sessions = core.inner.sessions.read().await;
        assert_eq!(sessions.len(), 2, "sessions must stay bounded by max_sessions");
        assert!(sessions.contains("s1"), "recently accessed s1 should be retained");
        assert!(sessions.contains("s3"), "newest s3 should be retained");
        assert!(!sessions.contains("s2"), "least-recently-used s2 should be evicted");
    }

    #[tokio::test]
    async fn issue_2169_cancel_guard_cleans_up_on_disconnect_drop_panic_and_concurrent_reuse() {
        let cancels: CancelMap = Arc::new(StdMutex::new(HashMap::new()));

        // 1. Simulated client disconnect / aborted future drops CancelGuard deterministically.
        let (started_tx, started_rx) = tokio::sync::oneshot::channel::<()>();
        let c1 = Arc::clone(&cancels);
        let handle = tokio::spawn(async move {
            let token = turn::new_cancel();
            let _guard = CancelGuard::register(&c1, "sess-abort".into(), token);
            let _ = started_tx.send(());
            std::future::pending::<()>().await;
        });
        started_rx.await.unwrap();
        assert!(cancels.lock().unwrap().contains_key("sess-abort"));
        handle.abort();
        let _ = handle.await;
        assert!(
            !cancels.lock().unwrap().contains_key("sess-abort"),
            "aborted request must clean up its cancel token via Drop"
        );

        // 2. Panic inside task also triggers Drop cleanup.
        let c2 = Arc::clone(&cancels);
        let panic_handle = tokio::spawn(async move {
            let token = turn::new_cancel();
            let _guard = CancelGuard::register(&c2, "sess-panic".into(), token);
            panic!("simulated handler panic");
        });
        assert!(panic_handle.await.is_err());
        assert!(
            !cancels.lock().unwrap().contains_key("sess-panic"),
            "panicking task must clean up its cancel token via Drop"
        );

        // 3. Concurrent overlapping session_id: dropping an older guard must NOT erase a newer token.
        let old_token = turn::new_cancel();
        let new_token = turn::new_cancel();
        let old_guard = CancelGuard::register(&cancels, "sess-shared".into(), Arc::clone(&old_token));
        let new_guard = CancelGuard::register(&cancels, "sess-shared".into(), Arc::clone(&new_token));
        drop(old_guard);
        assert!(
            cancels
                .lock()
                .unwrap()
                .get("sess-shared")
                .is_some_and(|active| Arc::ptr_eq(active, &new_token)),
            "stale guard drop must preserve newer token for same session_id"
        );
        drop(new_guard);
        assert!(!cancels.lock().unwrap().contains_key("sess-shared"));
    }
}
