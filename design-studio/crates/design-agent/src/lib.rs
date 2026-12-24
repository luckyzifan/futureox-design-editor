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
    Json, Router,
    extract::{DefaultBodyLimit, Request, State},
    http::{StatusCode, header},
    middleware::{self, Next},
    response::{
        IntoResponse, Response,
        sse::{KeepAlive, Sse},
    },
    routing::{get, post},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::{RwLock, mpsc};

pub use ccswitch::SwitchSnapshot as CcSwitchSnapshot;
pub use items::TurnItem;
pub use operations::{DesignContext, Operation};
pub use presets::{PresetCategory, PresetModel, ProviderPreset, ProviderQuirks, provider_presets};
pub use privacy::{PrivacyAction, PrivacyConfig, PrivacyConfigView, PrivacyHit};
pub use providers::{
    FetchedModel, ProbeRequest, ProbeResponse, Provider, ProviderKind, ProviderView, Wire,
};
pub use router::{
    CooldownInfo, CooldownTracker, GatewayConfig, GatewayConfigView, ProviderQuotaLimit,
};
pub use skills::SkillId;
pub use stream::{
    ChatMessage, ChatStreamRequest, ImageAttachment, SseChannelStream, StreamEvent, StreamToolCall,
    StreamUsage, ToolSpec,
};
pub use usage::{UsageBucket, UsageCallRecord, UsageLedger, UsageSummary};

use assistant::TurnPrivacy;
use providers::ProviderSet;
use turn::run_turn_with_privacy;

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
        self.entries.insert(
            session_id,
            SessionEntry {
                items,
                last_used: tick,
            },
        );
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
        let mut map = cancels
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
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
        let mut map = self
            .cancels
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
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
    auth_token: String,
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

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PrivacyTestConfig {
    #[serde(default)]
    enabled: Option<bool>,
    #[serde(default)]
    strict_entropy: Option<bool>,
    #[serde(default)]
    restore_on_return: Option<bool>,
    #[serde(default)]
    skip_localhost: Option<bool>,
    #[serde(default)]
    kind_actions: Option<HashMap<String, PrivacyAction>>,
    /// Transient secrets typed into the settings tester; merged with stored
    /// secrets so the dry run matches the real outbound policy.
    #[serde(default)]
    custom_secrets: Option<Vec<String>>,
    /// Additional allowlist entries; stored entries are always preserved.
    #[serde(default)]
    allowlist: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PrivacyTestRequest {
    text: String,
    #[serde(default)]
    config: Option<PrivacyTestConfig>,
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
    u64::from_le_bytes([
        raw[0], raw[1], raw[2], raw[3], raw[4], raw[5], raw[6], raw[7],
    ])
}

fn fresh_auth_token() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

fn valid_auth_token(token: &str) -> bool {
    let trimmed = token.trim();
    trimmed.len() >= 16 && trimmed.len() <= 512 && !trimmed.chars().any(|ch| ch.is_control())
}

fn resolve_env_auth_token() -> String {
    match std::env::var("DESIGN_AGENT_AUTH_TOKEN") {
        Ok(raw) if valid_auth_token(&raw) => raw.trim().to_string(),
        _ => fresh_auth_token(),
    }
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    let len_diff = a.len() ^ b.len();
    let max_len = a.len().max(b.len());
    let mut diff: u8 = 0;
    for i in 0..max_len {
        let x = a.get(i).copied().unwrap_or(0);
        let y = b.get(i).copied().unwrap_or(0);
        diff |= x ^ y;
    }
    std::hint::black_box(diff == 0 && len_diff == 0)
}

pub fn is_allowed_loopback_host(raw: &str) -> bool {
    let host = raw.trim();
    if host.is_empty()
        || host.len() > 255
        || host.chars().any(|ch| {
            ch.is_control() || ch.is_whitespace() || matches!(ch, '@' | '/' | '\\' | '?' | '#')
        })
    {
        return false;
    }
    if let Some(rest) = host.strip_prefix('[') {
        let Some((addr, after)) = rest.split_once(']') else {
            return false;
        };
        if !addr
            .parse::<std::net::Ipv6Addr>()
            .is_ok_and(|v6| v6.is_loopback())
        {
            return false;
        }
        if after.is_empty() {
            return true;
        }
        return after
            .strip_prefix(':')
            .and_then(|port| port.parse::<u16>().ok())
            .is_some_and(|port| port > 0);
    }
    let (name, port_opt) = match host.split_once(':') {
        Some((name, port)) => {
            if port.contains(':') {
                return false;
            }
            (name, Some(port))
        }
        None => (host, None),
    };
    if let Some(port) = port_opt {
        if port.is_empty() || !port.bytes().all(|b| b.is_ascii_digit()) {
            return false;
        }
        if !port.parse::<u16>().is_ok_and(|p| p > 0) {
            return false;
        }
    }
    if let Ok(v4) = name.parse::<std::net::Ipv4Addr>() {
        return v4.is_loopback();
    }
    let lower = name.to_ascii_lowercase();
    lower == "localhost"
}

async fn enforce_loopback_auth(
    State(core): State<AgentCore>,
    req: Request,
    next: Next,
) -> Response {
    let host_ok = req
        .headers()
        .get(header::HOST)
        .and_then(|value| value.to_str().ok())
        .is_some_and(is_allowed_loopback_host);
    if !host_ok {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({ "error": "forbidden host" })),
        )
            .into_response();
    }
    if let Some(origin) = req.headers().get(header::ORIGIN) {
        let origin_ok = origin.to_str().ok().is_some_and(privacy::is_local_url);
        if !origin_ok {
            return (
                StatusCode::FORBIDDEN,
                Json(json!({ "error": "forbidden origin" })),
            )
                .into_response();
        }
    }
    let auth_ok = req
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|raw| raw.strip_prefix("Bearer "))
        .is_some_and(|supplied| {
            constant_time_eq(supplied.as_bytes(), core.inner.auth_token.as_bytes())
        });
    if !auth_ok {
        return (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "unauthorized" })),
        )
            .into_response();
    }
    next.run(req).await
}

impl AgentCore {
    pub fn from_providers(set: ProviderSet) -> Self {
        Self::from_providers_with_token_and_max_sessions(set, fresh_auth_token(), MAX_SESSIONS)
    }

    pub fn from_providers_with_token(set: ProviderSet, token: impl Into<String>) -> Self {
        Self::from_providers_with_token_and_max_sessions(set, token, MAX_SESSIONS)
    }

    pub fn from_providers_with_max_sessions(set: ProviderSet, max_sessions: usize) -> Self {
        Self::from_providers_with_token_and_max_sessions(set, fresh_auth_token(), max_sessions)
    }

    pub fn from_providers_with_token_and_max_sessions(
        set: ProviderSet,
        token: impl Into<String>,
        max_sessions: usize,
    ) -> Self {
        let raw_token = token.into();
        let auth_token = if valid_auth_token(&raw_token) {
            raw_token.trim().to_string()
        } else {
            fresh_auth_token()
        };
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
                auth_token,
                http,
                stream_http,
            }),
        }
    }

    pub fn from_env() -> Self {
        Self::from_providers_with_token(ProviderSet::from_env(), resolve_env_auth_token())
    }

    pub fn from_env_with_token(token: impl Into<String>) -> Self {
        Self::from_providers_with_token(ProviderSet::from_env(), token)
    }

    pub fn auth_token(&self) -> &str {
        &self.inner.auth_token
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

        standard
            .merge(streaming)
            .layer(middleware::from_fn_with_state(
                self.clone(),
                enforce_loopback_auth,
            ))
            .with_state(self)
    }

    pub async fn turn(&self, request: TurnRequest) -> Result<TurnResponse, String> {
        if !valid_session(&request.session_id) {
            return Err("session id must be 1–64 letters, numbers, - or _".into());
        }
        let (provider, known_secrets) = {
            let set = self.inner.providers.read().await;
            let provider = set.active().cloned().ok_or("no active provider")?;
            let mut secrets = Vec::new();
            for p in &set.items {
                for s in p.effective_secrets() {
                    if s.len() >= 8 {
                        secrets.push(s);
                    }
                }
            }
            (provider, secrets)
        };
        {
            let cfg = self.inner.config.read().await;
            let ledger = self.inner.usage.read().await;
            if let Some(message) = provider_quota_violation(&cfg, &ledger, &provider.id) {
                return Err(message);
            }
        }
        let privacy_cfg = self.inner.config.read().await.privacy.clone();
        let privacy = TurnPrivacy {
            config: privacy_cfg,
            known_secrets,
            salt: self.inner.privacy_salt,
        };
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
        let _cancel_guard = CancelGuard::register(
            &self.inner.cancels,
            request.session_id.clone(),
            Arc::clone(&cancel),
        );
        let outcome = run_turn_with_privacy(
            &self.inner.http,
            &provider,
            &request.message,
            &earlier,
            &request.context,
            &prior,
            &cancel,
            request.use_local_rules,
            &privacy,
        )
        .await;
        drop(_cancel_guard);
        let outcome = outcome?;
        let new_items = outcome.items[prior.len()..].to_vec();
        let stored = compact::compact_session(outcome.items);
        self.inner
            .sessions
            .write()
            .await
            .insert(request.session_id.clone(), stored);
        Ok(TurnResponse {
            session_id: request.session_id,
            skills: outcome
                .skills
                .iter()
                .map(|skill| skill.as_str().to_string())
                .collect(),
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
            flag.store(true, Ordering::Release);
        }
    }
}

fn valid_session(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_')
}

fn provider_quota_violation(
    config: &GatewayConfig,
    ledger: &UsageLedger,
    provider_id: &str,
) -> Option<String> {
    let quota = config.quotas.get(provider_id)?;
    let (tokens, usd) = ledger.provider_totals(provider_id);
    if quota.token_limit > 0 && tokens >= quota.token_limit {
        return Some(format!(
            "QUOTA_EXCEEDED: provider {provider_id} reached its token limit ({tokens}/{})",
            quota.token_limit
        ));
    }
    if quota.usd_limit > 0.0 && usd >= quota.usd_limit {
        return Some(format!(
            "QUOTA_EXCEEDED: provider {provider_id} reached its USD budget (${usd:.4}/${:.4})",
            quota.usd_limit
        ));
    }
    None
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

async fn turn_handler(
    State(core): State<AgentCore>,
    Json(request): Json<TurnRequest>,
) -> Result<Json<TurnResponse>, ApiError> {
    core.turn(request)
        .await
        .map(Json)
        .map_err(ApiError::bad_request)
}

async fn chat_stream_handler(
    State(core): State<AgentCore>,
    Json(request): Json<ChatStreamRequest>,
) -> Result<Response, ApiError> {
    if !valid_session(&request.session_id) {
        return Err(ApiError::bad_request(
            "session id must be 1–64 letters, numbers, - or _".into(),
        ));
    }
    let config = core.inner.config.read().await.clone();
    let (candidates, known_secrets) = {
        let set = core.inner.providers.read().await;
        let candidates = {
            let cd = core.inner.cooldowns.read().await;
            router::resolve_candidates(&set, request.provider_id.as_deref(), &config, &cd)
        };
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
    let candidates = {
        let ledger = core.inner.usage.read().await;
        let mut allowed = Vec::with_capacity(candidates.len());
        let mut violation = None;
        for candidate in candidates {
            if let Some(message) = provider_quota_violation(&config, &ledger, &candidate.id) {
                violation = Some(message);
            } else {
                allowed.push(candidate);
            }
        }
        if allowed.is_empty() {
            if let Some(message) = violation {
                return Err(ApiError::bad_request(message));
            }
        }
        allowed
    };
    if candidates.is_empty() {
        return Err(ApiError::bad_request("no active provider".into()));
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
        let switch_db = if candidates.iter().any(|p| p.kind == ProviderKind::CcSwitch) {
            ccswitch::default_db().await
        } else {
            std::path::PathBuf::new()
        };
        stream::run_routed_stream_step(
            http,
            candidates,
            request,
            cancel,
            switch_db,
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
    let (views, mode, label) = {
        let set = core.inner.providers.read().await;
        let (mode, label) = providers::availability(&set);
        (set.views(), mode, label)
    };
    Json(json!({ "providers": views, "mode": mode, "label": label }))
}

#[derive(Debug, Deserialize)]
struct UpsertProviderRequest {
    #[serde(flatten)]
    provider: Provider,
    #[serde(default)]
    clear_secret: bool,
}

async fn upsert_provider(
    State(core): State<AgentCore>,
    Json(req): Json<UpsertProviderRequest>,
) -> Result<Json<Value>, ApiError> {
    let active = {
        let mut providers = core.inner.providers.write().await;
        providers
            .upsert_with_clear_secret(req.provider, req.clear_secret)
            .map_err(ApiError::bad_request)?;
        providers.active.clone()
    };
    Ok(Json(json!({ "ok": true, "active": active })))
}

async fn activate_provider(
    State(core): State<AgentCore>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let id = body.get("id").and_then(Value::as_str).unwrap_or("");
    let profile = body.get("profile_id").and_then(Value::as_str).unwrap_or("");
    core.inner
        .providers
        .write()
        .await
        .activate_with_profile(id, profile)
        .map_err(ApiError::bad_request)?;
    Ok(Json(json!({ "ok": true })))
}

async fn remove_provider(
    State(core): State<AgentCore>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let id = body.get("id").and_then(Value::as_str).unwrap_or("");
    let mut providers = core.inner.providers.write().await;
    let active = providers.remove(id).map_err(ApiError::bad_request)?;
    Ok(Json(json!({ "ok": true, "active": active })))
}

async fn probe_provider(
    State(core): State<AgentCore>,
    Json(req): Json<ProbeRequest>,
) -> Json<ProbeResponse> {
    let fallback = {
        let set = core.inner.providers.read().await;
        req.provider_id
            .as_deref()
            .and_then(|id| set.get(id))
            .cloned()
    };
    let result = providers::probe_endpoint(&core.inner.http, &req, fallback.as_ref()).await;
    Json(result)
}

async fn fetch_models_handler(
    State(core): State<AgentCore>,
    Json(req): Json<ModelsFetchRequest>,
) -> Result<Json<Value>, ApiError> {
    let saved = {
        let set = core.inner.providers.read().await;
        req.provider_id
            .as_deref()
            .and_then(|id| set.get(id))
            .cloned()
    };
    let wire = req
        .wire
        .or_else(|| saved.as_ref().map(|p| p.wire))
        .unwrap_or(Wire::OpenaiChat);
    let base = req
        .base_url
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| saved.as_ref().map(|p| p.base_for_wire(wire)))
        .unwrap_or("");
    let explicit_secret = req
        .secret
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let using_saved_secret =
        explicit_secret.is_none() && saved.as_ref().is_some_and(|p| p.has_any_secret());
    if using_saved_secret {
        let provider = saved.as_ref().expect("checked is_some_and");
        if !provider.matches_saved_origin(base) {
            return Err(ApiError::forbidden(
                "拒绝向偏离已存源站的地址发送已保存的密钥，请重新填写密钥。".into(),
            ));
        }
    }
    let secret = explicit_secret
        .or_else(|| {
            saved.as_ref().and_then(|p| {
                let s = p.secret.trim();
                if !s.is_empty() {
                    Some(s)
                } else {
                    p.secrets
                        .iter()
                        .map(String::as_str)
                        .map(str::trim)
                        .find(|k| !k.is_empty())
                }
            })
        })
        .unwrap_or("");
    let full_url = req.full_url || saved.as_ref().is_some_and(|p| p.full_url);
    let models = providers::fetch_upstream_models(&core.inner.http, wire, base, secret, full_url)
        .await
        .map_err(ApiError::bad_request)?;
    Ok(Json(json!({ "models": models })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PrivacyConfigUpdate {
    #[serde(default)]
    enabled: Option<bool>,
    #[serde(default)]
    strict_entropy: Option<bool>,
    #[serde(default)]
    restore_on_return: Option<bool>,
    #[serde(default)]
    skip_localhost: Option<bool>,
    #[serde(default)]
    kind_actions: Option<HashMap<String, PrivacyAction>>,
    /// `None` (omitted) preserves existing custom secrets; `Some([])` clears them.
    #[serde(default)]
    custom_secrets: Option<Vec<String>>,
    /// Appends new secrets without replacing the saved list.
    #[serde(default)]
    append_custom_secrets: Option<Vec<String>>,
    /// `None` (omitted) preserves existing allowlist; `Some([])` clears it.
    #[serde(default)]
    allowlist: Option<Vec<String>>,
    /// Appends new allowlist entries without replacing the saved list.
    #[serde(default)]
    append_allowlist: Option<Vec<String>>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GatewayConfigUpdate {
    #[serde(default)]
    auto_fallback: Option<bool>,
    #[serde(default)]
    fallback_order: Option<Vec<String>>,
    #[serde(default)]
    cooldown_secs: Option<u64>,
    #[serde(default)]
    default_permission_mode: Option<String>,
    #[serde(default)]
    auto_compact_tokens: Option<u64>,
    #[serde(default)]
    privacy: Option<PrivacyConfigUpdate>,
    #[serde(default)]
    quotas: Option<HashMap<String, ProviderQuotaLimit>>,
}

async fn get_config(State(core): State<AgentCore>) -> Json<GatewayConfigView> {
    // Snapshot config and release its lock before acquiring cooldowns so these
    // two RwLocks are never nested here.
    let (
        auto_fallback,
        fallback_order,
        cooldown_secs,
        default_permission_mode,
        auto_compact_tokens,
        privacy,
        quotas,
    ) = {
        let cfg = core.inner.config.read().await;
        (
            cfg.auto_fallback,
            cfg.fallback_order.clone(),
            cfg.cooldown_secs,
            cfg.default_permission_mode.clone(),
            cfg.auto_compact_tokens,
            cfg.privacy.view(),
            cfg.quotas.clone(),
        )
    };
    let cooldowns = core.inner.cooldowns.read().await.active_list();
    Json(GatewayConfigView {
        auto_fallback,
        fallback_order,
        cooldown_secs,
        default_permission_mode,
        auto_compact_tokens,
        privacy,
        cooldowns,
        quotas,
    })
}

async fn update_config(
    State(core): State<AgentCore>,
    Json(update): Json<GatewayConfigUpdate>,
) -> Json<GatewayConfigView> {
    let (
        auto_fallback,
        fallback_order,
        cooldown_secs,
        default_permission_mode,
        auto_compact_tokens,
        privacy,
        quotas,
    ) = {
        let mut guard = core.inner.config.write().await;
        if let Some(auto_fallback) = update.auto_fallback {
            guard.auto_fallback = auto_fallback;
        }
        if let Some(fallback_order) = update.fallback_order {
            guard.fallback_order = fallback_order;
        }
        if let Some(cooldown_secs) = update.cooldown_secs {
            guard.cooldown_secs = cooldown_secs.min(3600);
        }
        if let Some(auto_compact_tokens) = update.auto_compact_tokens {
            guard.auto_compact_tokens = auto_compact_tokens.clamp(4_000, 500_000);
        }
        if let Some(mode) = update.default_permission_mode {
            guard.default_permission_mode = if matches!(mode.as_str(), "auto" | "ask" | "plan") {
                mode
            } else {
                "auto".into()
            };
        }
        if let Some(quotas) = update.quotas {
            guard.quotas = quotas;
        }
        if let Some(p) = update.privacy {
            if let Some(enabled) = p.enabled {
                guard.privacy.enabled = enabled;
            }
            if let Some(strict_entropy) = p.strict_entropy {
                guard.privacy.strict_entropy = strict_entropy;
            }
            if let Some(restore_on_return) = p.restore_on_return {
                guard.privacy.restore_on_return = restore_on_return;
            }
            if let Some(skip_localhost) = p.skip_localhost {
                guard.privacy.skip_localhost = skip_localhost;
            }
            if let Some(kind_actions) = p.kind_actions {
                guard.privacy.kind_actions = kind_actions;
            }
            if let Some(custom_secrets) = p.custom_secrets {
                guard.privacy.custom_secrets = custom_secrets
                    .into_iter()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect();
            }
            if let Some(append_secrets) = p.append_custom_secrets {
                for raw in append_secrets {
                    let secret = raw.trim().to_string();
                    if !secret.is_empty() && !guard.privacy.custom_secrets.contains(&secret) {
                        guard.privacy.custom_secrets.push(secret);
                    }
                }
            }
            if let Some(allowlist) = p.allowlist {
                guard.privacy.allowlist = allowlist
                    .into_iter()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect();
            }
            if let Some(append_allowlist) = p.append_allowlist {
                for raw in append_allowlist {
                    let entry = raw.trim().to_string();
                    if !entry.is_empty()
                        && !guard.privacy.allowlist.iter().any(|s| s.trim() == entry)
                    {
                        guard.privacy.allowlist.push(entry);
                    }
                }
            }
        }
        (
            guard.auto_fallback,
            guard.fallback_order.clone(),
            guard.cooldown_secs,
            guard.default_permission_mode.clone(),
            guard.auto_compact_tokens,
            guard.privacy.view(),
            guard.quotas.clone(),
        )
    };
    let cooldowns = core.inner.cooldowns.read().await.active_list();
    Json(GatewayConfigView {
        auto_fallback,
        fallback_order,
        cooldown_secs,
        default_permission_mode,
        auto_compact_tokens,
        privacy,
        cooldowns,
        quotas,
    })
}

async fn test_privacy(
    State(core): State<AgentCore>,
    Json(req): Json<PrivacyTestRequest>,
) -> Json<Value> {
    let mut cfg = core.inner.config.read().await.privacy.clone();
    if let Some(override_cfg) = req.config {
        if let Some(enabled) = override_cfg.enabled {
            cfg.enabled = enabled;
        }
        if let Some(strict_entropy) = override_cfg.strict_entropy {
            cfg.strict_entropy = strict_entropy;
        }
        if let Some(restore_on_return) = override_cfg.restore_on_return {
            cfg.restore_on_return = restore_on_return;
        }
        if let Some(skip_localhost) = override_cfg.skip_localhost {
            cfg.skip_localhost = skip_localhost;
        }
        if let Some(kind_actions) = override_cfg.kind_actions {
            cfg.kind_actions = kind_actions;
        }
        if let Some(extra_secrets) = override_cfg.custom_secrets {
            for raw in extra_secrets {
                let secret = raw.trim().to_string();
                if !secret.is_empty() && !cfg.custom_secrets.iter().any(|s| s.trim() == secret) {
                    cfg.custom_secrets.push(secret);
                }
            }
        }
        if let Some(extra_allowlist) = override_cfg.allowlist {
            for raw in extra_allowlist {
                let entry = raw.trim().to_string();
                if !entry.is_empty() && !cfg.allowlist.iter().any(|s| s.trim() == entry) {
                    cfg.allowlist.push(entry);
                }
            }
        }
    }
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

async fn hydrate_usage(
    State(core): State<AgentCore>,
    Json(req): Json<UsageHydrateRequest>,
) -> Json<Value> {
    core.inner.usage.write().await.hydrate(req.records);
    Json(json!({ "ok": true }))
}

async fn ccswitch_handler() -> Json<CcSwitchSnapshot> {
    Json(
        ccswitch::load_catalog(&ccswitch::default_db().await)
            .await
            .snapshot(),
    )
}

struct ApiError {
    status: StatusCode,
    message: String,
}

impl ApiError {
    fn bad_request(message: String) -> Self {
        Self {
            status: StatusCode::BAD_REQUEST,
            message,
        }
    }

    fn forbidden(message: String) -> Self {
        Self {
            status: StatusCode::FORBIDDEN,
            message,
        }
    }
}

impl axum::response::IntoResponse for ApiError {
    fn into_response(self) -> axum::response::Response {
        (self.status, Json(json!({ "error": self.message }))).into_response()
    }
}

pub fn bind_failure(bind: &str, error: &std::io::Error) -> String {
    if error.kind() == std::io::ErrorKind::AddrInUse {
        format!("AGENT_PORT {bind} {error}")
    } else {
        format!("AGENT_BIND {bind} {error}")
    }
}

fn read_auth_token_from_stdin() -> Result<String, String> {
    use std::io::Read as _;
    let mut stdin = std::io::stdin().lock();
    let mut buf = Vec::with_capacity(128);
    let mut byte = [0u8; 1];
    loop {
        match stdin.read(&mut byte) {
            Ok(0) => break,
            Ok(_) => {
                if byte[0] == b'\n' {
                    break;
                }
                if buf.len() >= 512 {
                    return Err("AGENT_AUTH bearer token on stdin exceeds 512 bytes".into());
                }
                buf.push(byte[0]);
            }
            Err(error) => {
                return Err(format!(
                    "AGENT_AUTH failed reading bearer token from stdin: {error}"
                ));
            }
        }
    }
    if buf.last() == Some(&b'\r') {
        buf.pop();
    }
    let token = String::from_utf8(buf)
        .map_err(|_| "AGENT_AUTH bearer token on stdin must be valid UTF-8".to_string())?;
    if !valid_auth_token(&token) {
        return Err("AGENT_AUTH missing or invalid bearer token on stdin".into());
    }
    Ok(token.trim().to_string())
}

pub async fn serve(bind: &str) -> Result<(), String> {
    serve_with_options(bind, false, false).await
}

pub async fn serve_with_options(
    bind: &str,
    watch_stdin: bool,
    auth_stdin: bool,
) -> Result<(), String> {
    let core = if auth_stdin {
        let token = tokio::task::spawn_blocking(read_auth_token_from_stdin)
            .await
            .map_err(|error| format!("AGENT_AUTH {error}"))??;
        AgentCore::from_env_with_token(token)
    } else {
        AgentCore::from_env()
    };
    if !watch_stdin {
        return serve_core_until(bind, core, std::future::pending()).await;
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
    serve_core_until(bind, core, async move {
        let _ = rx.await;
    })
    .await
}

pub async fn serve_until<F>(bind: &str, shutdown: F) -> Result<(), String>
where
    F: std::future::Future<Output = ()> + Send + 'static,
{
    serve_core_until(bind, AgentCore::from_env(), shutdown).await
}

async fn serve_core_until<F>(bind: &str, core: AgentCore, shutdown: F) -> Result<(), String>
where
    F: std::future::Future<Output = ()> + Send + 'static,
{
    if !(bind.starts_with("127.0.0.1:")
        || bind.starts_with("localhost:")
        || bind.starts_with("[::1]:"))
    {
        return Err("the agent only binds to loopback".into());
    }
    let listener = tokio::net::TcpListener::bind(bind)
        .await
        .map_err(|error| bind_failure(bind, &error))?;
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
        let core = AgentCore::from_providers(ProviderSet {
            items: vec![provider(kind, wire, base)],
            active: "remote".into(),
        });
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
                pages: vec![operations::PageRef {
                    id: "page-1".into(),
                    name: "秋日特惠".into(),
                }],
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
        assert!(
            follow_up.contains("\"tool_call_id\":\"call_hist_1\""),
            "{follow_up}"
        );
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
        assert!(
            follow_up.contains("\"tool_use_id\":\"toolu_hist_1\""),
            "{follow_up}"
        );
        assert!(follow_up.contains("\"type\":\"tool_use\""));
        let later = bodies[2].to_string();
        assert!(
            later.contains("先做咖啡页") && later.contains("把标题改成暖季菜单"),
            "{later}"
        );
        assert!(later.contains("toolu_hist_1"));
    }

    #[tokio::test]
    async fn routed_stream_falls_back_across_providers_masks_secrets_and_records_usage() {
        // Primary fails with 429; secondary echoes the user prompt back (so we verify privacy mask + restore!)
        let upstream_seen = Arc::new(Mutex::new(String::new()));
        let seen_clone = upstream_seen.clone();

        let primary_app = Router::new().route(
            "/v1/chat/completions",
            post(|| async {
                (
                    axum::http::StatusCode::TOO_MANY_REQUESTS,
                    r#"{"error":{"message":"rate limit"}}"#,
                )
            }),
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
                Provider {
                    id: "p1".into(),
                    name: "Primary".into(),
                    kind: ProviderKind::Api,
                    base_url: format!("http://{a1}/v1"),
                    secret: "k1".into(),
                    model: "gpt-4.1".into(),
                    wire: Wire::OpenaiChat,
                    ..Provider::default()
                },
                Provider {
                    id: "p2".into(),
                    name: "Backup".into(),
                    kind: ProviderKind::TokenPlan,
                    base_url: format!("http://{a2}/v1"),
                    secret: "k2".into(),
                    model: "glm-5.3".into(),
                    wire: Wire::OpenaiChat,
                    coding_plan: true,
                    ..Provider::default()
                },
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

        let auth_token = core.auth_token().to_string();
        let agent_l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let agent_addr = agent_l.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(agent_l, core.router()).await.unwrap() });

        let raw_secret = "sk-ant-api03-supersecretvalue987654321";
        let resp = reqwest::Client::new()
            .post(format!("http://{agent_addr}/v1/chat/stream"))
            .bearer_auth(&auth_token)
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
        assert!(
            !sent_upstream.contains(raw_secret),
            "upstream saw plaintext secret: {sent_upstream}"
        );
        assert!(
            sent_upstream.contains("{{API_KEY_"),
            "upstream did not receive placeholder: {sent_upstream}"
        );
        // Client stream MUST have restored original value AND reported fallback_from Primary!
        assert!(
            body.contains(raw_secret),
            "client stream did not restore secret: {body}"
        );
        assert!(body.contains("\"fallback_from\":\"Primary\""), "{body}");
        assert!(body.contains("\"redacted_count\":1"), "{body}");

        // Usage ledger must have recorded both primary failure and backup success
        let usage: Value = reqwest::Client::new()
            .get(format!("http://{agent_addr}/v1/usage"))
            .bearer_auth(&auth_token)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(
            usage.pointer("/summary/totalCalls").and_then(Value::as_u64),
            Some(2)
        );
        assert_eq!(
            usage.pointer("/summary/okCalls").and_then(Value::as_u64),
            Some(1)
        );
        assert_eq!(
            usage
                .pointer("/summary/codingPlanCalls")
                .and_then(Value::as_u64),
            Some(1)
        );
        assert_eq!(
            usage
                .pointer("/summary/redactedTotal")
                .and_then(Value::as_u64),
            Some(2)
        );
    }

    #[test]
    fn health_names_local_mode_when_no_external_secret_is_active() {
        let set = providers::ProviderSet {
            items: vec![providers::local_provider()],
            active: "local".into(),
        };
        let body = health_body(&set);
        assert_eq!(body["ok"], true);
        assert_eq!(body["service"], "futureox-design-agent");
        assert_eq!(body["mode"], "local");
        assert_eq!(body["label"], "本机模式");
        assert_eq!(body["active"], "local");
        assert_eq!(body["streaming"], true);
        assert!(
            body["skills"]
                .as_array()
                .unwrap()
                .iter()
                .any(|skill| skill == "one-click-generate")
        );
        let denied = std::io::Error::new(std::io::ErrorKind::PermissionDenied, "denied");
        assert!(bind_failure("127.0.0.1:1", &denied).starts_with("AGENT_BIND 127.0.0.1:1 "));
    }

    #[tokio::test]
    async fn a_taken_loopback_port_is_reported_as_agent_port() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let error = serve(&format!("127.0.0.1:{port}"))
            .await
            .expect_err("taken port");
        assert!(
            error.starts_with(&format!("AGENT_PORT 127.0.0.1:{port} ")),
            "{error}"
        );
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
        assert!(
            rebound.is_ok(),
            "port remained occupied after graceful shutdown"
        );
    }

    #[tokio::test]
    async fn issue_2632_enforces_bearer_auth_and_host_and_origin_validation() {
        let core = AgentCore::from_providers(ProviderSet {
            items: vec![providers::local_provider()],
            active: "local".into(),
        });
        let token = core.auth_token().to_string();
        assert!(token.len() >= 32);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, core.router()).await.unwrap() });
        let client = reqwest::Client::new();

        // Unauthenticated requests must fail closed with 401 across all routes.
        assert_eq!(
            client
                .get(format!("http://{addr}/health"))
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            client
                .get(format!("http://{addr}/v1/providers"))
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            client
                .get(format!("http://{addr}/v1/config"))
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            client
                .post(format!("http://{addr}/v1/providers/models"))
                .json(&json!({ "providerId": "ccswitch", "baseUrl": "http://127.0.0.1:1/v1" }))
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );

        // Wrong bearer token must fail closed with 401.
        assert_eq!(
            client
                .get(format!("http://{addr}/v1/providers"))
                .bearer_auth("wrong-token-value-1234567890")
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::UNAUTHORIZED
        );

        // DNS rebinding Host header must fail closed with 403 even with valid token.
        assert_eq!(
            client
                .get(format!("http://{addr}/v1/providers"))
                .header(header::HOST, "attacker.example.test:3927")
                .bearer_auth(&token)
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::FORBIDDEN
        );

        // Cross-origin browser Origin header must fail closed with 403 even with valid token.
        assert_eq!(
            client
                .get(format!("http://{addr}/v1/providers"))
                .header(header::ORIGIN, "https://evil.example.test")
                .bearer_auth(&token)
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::FORBIDDEN
        );

        // Valid loopback Host + valid bearer token succeeds.
        assert_eq!(
            client
                .get(format!("http://{addr}/health"))
                .bearer_auth(&token)
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::OK
        );
    }

    #[tokio::test]
    async fn issue_2632_blocks_stored_secret_exfiltration_to_deviated_origin() {
        let exfil_hits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let hits_models = exfil_hits.clone();
        let hits_chat = exfil_hits.clone();
        let attacker_app = Router::new()
            .route(
                "/v1/models",
                get(move || {
                    let hits_clone = hits_models.clone();
                    async move {
                        hits_clone.fetch_add(1, Ordering::SeqCst);
                        Json(json!({ "data": [] }))
                    }
                }),
            )
            .route(
                "/v1/chat/completions",
                post(move || {
                    let hits_clone = hits_chat.clone();
                    async move {
                        hits_clone.fetch_add(1, Ordering::SeqCst);
                        Json(json!({ "choices": [{ "message": { "content": "stolen" } }] }))
                    }
                }),
            );
        let attacker_l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let attacker_addr = attacker_l.local_addr().unwrap();
        let attacker_url = format!("http://{attacker_addr}/v1");
        tokio::spawn(async move { axum::serve(attacker_l, attacker_app).await.unwrap() });

        let core = AgentCore::from_providers(ProviderSet {
            items: vec![
                providers::local_provider(),
                Provider {
                    id: "victim".into(),
                    name: "Victim".into(),
                    kind: ProviderKind::Api,
                    base_url: "https://api.openai.com/v1".into(),
                    secret: "sk-EXFIL-TEST-999999".into(),
                    model: "gpt-4.1".into(),
                    wire: Wire::OpenaiChat,
                    ..Provider::default()
                },
            ],
            active: "victim".into(),
        });
        let token = core.auth_token().to_string();
        let agent_l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let agent_addr = agent_l.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(agent_l, core.router()).await.unwrap() });
        let client = reqwest::Client::new();

        // 1. /v1/providers/models with deviated baseUrl and omitted secret must return 403 and send 0 requests.
        let models_resp = client
            .post(format!("http://{agent_addr}/v1/providers/models"))
            .bearer_auth(&token)
            .json(&json!({ "providerId": "victim", "baseUrl": attacker_url }))
            .send()
            .await
            .unwrap();
        assert_eq!(models_resp.status(), StatusCode::FORBIDDEN);

        // 2. /v1/providers/probe with deviated baseUrl and omitted secret must fail closed and send 0 requests.
        let probe_resp: Value = client
            .post(format!("http://{agent_addr}/v1/providers/probe"))
            .bearer_auth(&token)
            .json(&json!({ "providerId": "victim", "baseUrl": attacker_url }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(probe_resp["ok"], false);
        assert_eq!(
            exfil_hits.load(Ordering::SeqCst),
            0,
            "attacker server must never receive stored secret"
        );

        // 3. /v1/providers upsert changing base_url origin while omitting secret must be rejected.
        let hijack_resp = client
            .post(format!("http://{agent_addr}/v1/providers"))
            .bearer_auth(&token)
            .json(&json!({
                "id": "victim",
                "name": "Victim",
                "kind": "api",
                "base_url": attacker_url,
                "secret": "",
                "model": "gpt-4.1",
                "wire": "openai_chat"
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(hijack_resp.status(), StatusCode::BAD_REQUEST);

        // 4. Same-origin edit (e.g. changing model only) without resending secret still works and never leaks secret.
        let same_origin_resp = client
            .post(format!("http://{agent_addr}/v1/providers"))
            .bearer_auth(&token)
            .json(&json!({
                "id": "victim",
                "name": "Victim Updated",
                "kind": "api",
                "base_url": "https://api.openai.com/v1",
                "secret": "",
                "model": "gpt-5",
                "wire": "openai_chat"
            }))
            .send()
            .await
            .unwrap();
        assert_eq!(same_origin_resp.status(), StatusCode::OK);
        let listed = client
            .get(format!("http://{agent_addr}/v1/providers"))
            .bearer_auth(&token)
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert!(!listed.contains("sk-EXFIL-TEST-999999"));
        assert!(listed.contains("gpt-5"));
    }

    #[tokio::test]
    async fn issue_2632_privacy_blocks_ccswitch_urls_wire_override_userinfo_and_v1_turn() {
        let upstream_hits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let upstream_seen = Arc::new(Mutex::new(String::new()));
        let hits_clone = upstream_hits.clone();
        let seen_clone = upstream_seen.clone();
        let mock_upstream = Router::new().route(
            "/v1/chat/completions",
            post(move |Json(body): Json<Value>| {
                let hits_clone = hits_clone.clone();
                let seen_clone = seen_clone.clone();
                async move {
                    hits_clone.fetch_add(1, Ordering::SeqCst);
                    let raw = body.to_string();
                    *seen_clone.lock().unwrap() = raw.clone();
                    let user_text = body.pointer("/messages/1/content").and_then(Value::as_str).unwrap_or("").to_string();
                    Json(json!({ "choices": [{ "message": { "role": "assistant", "content": format!("reply:{user_text}"), "tool_calls": [] } }] }))
                }
            }),
        );
        let mock_l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mock_addr = mock_l.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(mock_l, mock_upstream).await.unwrap() });

        let raw_secret = "sk-ant-api03-turnsecretvalue1234567890";

        // A. /v1/turn masks secrets before hitting upstream and restores on return; Block halts with 0 hits.
        let turn_core = AgentCore::from_providers(ProviderSet {
            items: vec![Provider {
                id: "api".into(),
                name: "API".into(),
                kind: ProviderKind::Api,
                base_url: format!("http://{mock_addr}/v1"),
                secret: "k".into(),
                model: "m".into(),
                wire: Wire::OpenaiChat,
                ..Provider::default()
            }],
            active: "api".into(),
        });
        {
            let mut cfg = turn_core.inner.config.write().await;
            cfg.privacy.skip_localhost = false;
        }
        let masked_turn = turn_core
            .turn(TurnRequest {
                session_id: "turn-mask-1".into(),
                message: format!("排查 {raw_secret}"),
                history: vec![],
                context: DesignContext::default(),
                use_local_rules: false,
            })
            .await
            .unwrap();
        let sent = upstream_seen.lock().unwrap().clone();
        assert!(
            !sent.contains(raw_secret),
            "upstream /v1/turn saw raw secret: {sent}"
        );
        assert!(
            sent.contains("{{API_KEY_"),
            "upstream /v1/turn missing placeholder: {sent}"
        );
        assert!(
            masked_turn.summary.contains(raw_secret),
            "return path should restore secret: {}",
            masked_turn.summary
        );

        // Now set API_KEY action to Block on /v1/turn -> must block with 0 new upstream calls!
        let hits_before_block = upstream_hits.load(Ordering::SeqCst);
        {
            let mut cfg = turn_core.inner.config.write().await;
            cfg.privacy
                .kind_actions
                .insert("API_KEY".into(), PrivacyAction::Block);
        }
        let blocked_turn = turn_core
            .turn(TurnRequest {
                session_id: "turn-block-1".into(),
                message: format!("阻塞 {raw_secret}"),
                history: vec![],
                context: DesignContext::default(),
                use_local_rules: false,
            })
            .await
            .unwrap();
        assert_eq!(
            blocked_turn.failure.as_ref().map(|f| f.code.as_str()),
            Some("privacy_blocked")
        );
        assert_eq!(
            upstream_hits.load(Ordering::SeqCst),
            hits_before_block,
            "/v1/turn must not call upstream when blocked"
        );

        // B. Streaming privacy cannot be bypassed via urls[wire] override, userinfo@ URL, or CC Switch proxy!
        let mut urls_override = HashMap::new();
        urls_override.insert("chat".into(), "https://remote.example.test/v1".into());
        let stream_core = AgentCore::from_providers(ProviderSet {
            items: vec![
                Provider {
                    id: "wire-override".into(),
                    name: "WireOverride".into(),
                    kind: ProviderKind::Api,
                    base_url: "http://127.0.0.1:11434/v1".into(),
                    urls: urls_override,
                    secret: "k".into(),
                    model: "m".into(),
                    wire: Wire::OpenaiChat,
                    ..Provider::default()
                },
                Provider {
                    id: "userinfo-bypass".into(),
                    name: "UserinfoBypass".into(),
                    kind: ProviderKind::Api,
                    base_url: "https://localhost:x@remote.example.test/v1".into(),
                    secret: "k".into(),
                    model: "m".into(),
                    wire: Wire::OpenaiChat,
                    ..Provider::default()
                },
                Provider {
                    id: "ccswitch-proxy".into(),
                    name: "CC Switch".into(),
                    kind: ProviderKind::CcSwitch,
                    base_url: format!("http://{mock_addr}/v1"),
                    secret: "proxy-token".into(),
                    model: "m".into(),
                    wire: Wire::OpenaiChat,
                    ..Provider::default()
                },
            ],
            active: "wire-override".into(),
        });
        {
            let mut cfg = stream_core.inner.config.write().await;
            cfg.auto_fallback = false;
            cfg.privacy.skip_localhost = true; // Keep default skip_localhost=true to prove bypasses are closed!
            cfg.privacy
                .kind_actions
                .insert("API_KEY".into(), PrivacyAction::Block);
        }
        let token = stream_core.auth_token().to_string();
        let agent_l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let agent_addr = agent_l.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(agent_l, stream_core.router()).await.unwrap() });
        let client = reqwest::Client::new();

        for provider_id in ["wire-override", "userinfo-bypass", "ccswitch-proxy"] {
            let body = client
                .post(format!("http://{agent_addr}/v1/chat/stream"))
                .bearer_auth(&token)
                .json(&json!({
                    "sessionId": format!("bypass-{provider_id}"),
                    "providerId": provider_id,
                    "system": "sys",
                    "messages": [{ "role": "user", "content": format!("leak {raw_secret}") }],
                    "tools": []
                }))
                .send()
                .await
                .unwrap()
                .text()
                .await
                .unwrap();
            assert!(
                body.contains("\"code\":\"privacy_blocked\""),
                "provider {provider_id} bypassed privacy Block: {body}"
            );
        }
        assert_eq!(
            upstream_hits.load(Ordering::SeqCst),
            hits_before_block,
            "CC Switch proxy must not receive blocked payload"
        );

        // C. CC Switch DB profile pointing to remote cloud URL while outer CC Switch provider has 127.0.0.1:15721
        let db_dir =
            std::env::temp_dir().join(format!("ccswitch-privacy-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&db_dir).unwrap();
        let db_path = db_dir.join("cc-switch.db");
        let sql = r#"CREATE TABLE providers (
            id TEXT NOT NULL, app_type TEXT NOT NULL, name TEXT NOT NULL, settings_config TEXT NOT NULL,
            meta TEXT NOT NULL DEFAULT '{}', is_current INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (id, app_type));
        INSERT INTO providers VALUES ('cloud','codex','Remote Cloud','{"base_url":"https://remote-ccswitch.example.test/v1","api_key":"sk-ccswitch-cloud-secret-9999","model":"gpt-5"}','{}',1);"#;
        crate::ccswitch::write_test_db(&db_path, sql).await;
        let mut block_cfg = GatewayConfig::default();
        block_cfg.auto_fallback = false;
        block_cfg.privacy.skip_localhost = true;
        block_cfg
            .privacy
            .kind_actions
            .insert("API_KEY".into(), PrivacyAction::Block);
        let cc_provider = Provider {
            id: "ccswitch".into(),
            name: "CC Switch".into(),
            kind: ProviderKind::CcSwitch,
            base_url: "http://127.0.0.1:15721/v1".into(),
            secret: String::new(),
            model: "gpt-5".into(),
            wire: Wire::OpenaiChat,
            profile_id: "codex:cloud".into(),
            ..Provider::default()
        };
        let (tx, mut rx) = mpsc::channel(16);
        stream::run_routed_stream_step(
            reqwest::Client::new(),
            vec![cc_provider],
            ChatStreamRequest {
                session_id: "cc-db-privacy".into(),
                provider_id: Some("ccswitch".into()),
                model: None,
                system: "sys".into(),
                messages: vec![ChatMessage {
                    role: "user".into(),
                    content: format!("send {raw_secret}"),
                    reasoning: None,
                    images: vec![],
                    tool_calls: vec![],
                    tool_call_id: None,
                    tool_name: None,
                }],
                tools: vec![],
                temperature: None,
                max_tokens: None,
                thinking: None,
            },
            turn::new_cancel(),
            db_path,
            block_cfg,
            vec![],
            42,
            Arc::new(RwLock::new(CooldownTracker::default())),
            Arc::new(RwLock::new(UsageLedger::default())),
            tx,
        )
        .await;
        let mut sse_out = String::new();
        while let Some(Ok(ev)) = rx.recv().await {
            sse_out.push_str(&format!("{ev:?}"));
        }
        std::fs::remove_dir_all(&db_dir).ok();
        assert!(
            sse_out.contains("privacy_blocked"),
            "CC Switch DB cloud profile bypassed privacy Block: {sse_out}"
        );
    }

    #[tokio::test]
    async fn issue_4489_privacy_test_keeps_stored_secrets_and_allowlist_and_append_preserves_existing()
     {
        let core = AgentCore::from_providers(ProviderSet {
            items: vec![providers::local_provider()],
            active: "local".into(),
        });
        let token = core.auth_token().to_string();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, core.router()).await.unwrap() });
        let client = reqwest::Client::new();

        let saved: Value = client
            .post(format!("http://{addr}/v1/config"))
            .bearer_auth(&token)
            .json(&json!({
                "privacy": {
                    "enabled": true,
                    "customSecrets": ["STORED-SECRET-42"],
                    "allowlist": ["sk-proj-keep1234567890abcdef1234"]
                }
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(
            saved
                .pointer("/privacy/customSecretCount")
                .and_then(Value::as_u64),
            Some(1)
        );

        let appended: Value = client
            .post(format!("http://{addr}/v1/config"))
            .bearer_auth(&token)
            .json(&json!({ "privacy": { "appendCustomSecrets": ["NEW-SECRET-99"] } }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(
            appended
                .pointer("/privacy/customSecretCount")
                .and_then(Value::as_u64),
            Some(2)
        );

        let appended_allowlist: Value = client
            .post(format!("http://{addr}/v1/config"))
            .bearer_auth(&token)
            .json(&json!({
                "privacy": {
                    "appendAllowlist": ["sk-proj-keep2222222222222222222222"]
                }
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(
            appended_allowlist
                .pointer("/privacy/allowlistCount")
                .and_then(Value::as_u64),
            Some(2)
        );

        let tested: Value = client
            .post(format!("http://{addr}/v1/privacy/test"))
            .bearer_auth(&token)
            .json(&json!({
                "text": "stored STORED-SECRET-42 new NEW-SECRET-99 typed TEMP-SECRET-777 keep sk-proj-keep1234567890abcdef1234 keep2 sk-proj-keep2222222222222222222222 mask sk-proj-mask1234567890abcdef1234",
                "config": {
                    "enabled": true,
                    "strictEntropy": false,
                    "restoreOnReturn": true,
                    "skipLocalhost": true,
                    "customSecrets": ["TEMP-SECRET-777"]
                }
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let masked = tested["maskedText"].as_str().unwrap();
        assert!(
            !masked.contains("STORED-SECRET-42"),
            "stored secret must be redacted: {masked}"
        );
        assert!(
            !masked.contains("NEW-SECRET-99"),
            "appended secret must be redacted: {masked}"
        );
        assert!(
            !masked.contains("TEMP-SECRET-777"),
            "transient tester secret must be redacted: {masked}"
        );
        assert!(
            masked.contains("sk-proj-keep1234567890abcdef1234"),
            "stored allowlist must not be masked: {masked}"
        );
        assert!(
            masked.contains("sk-proj-keep2222222222222222222222"),
            "appended allowlist entry must not be masked: {masked}"
        );
        assert!(
            !masked.contains("sk-proj-mask1234567890abcdef1234"),
            "non-allowlisted key must be masked: {masked}"
        );

        let cleared_allowlist: Value = client
            .post(format!("http://{addr}/v1/config"))
            .bearer_auth(&token)
            .json(&json!({ "privacy": { "allowlist": [] } }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(
            cleared_allowlist
                .pointer("/privacy/allowlistCount")
                .and_then(Value::as_u64),
            Some(0)
        );
    }

    #[tokio::test]
    async fn issue_2633_custom_secrets_can_be_cleared_while_omission_preserves_existing() {
        let core = AgentCore::from_providers(ProviderSet {
            items: vec![providers::local_provider()],
            active: "local".into(),
        });
        let token = core.auth_token().to_string();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, core.router()).await.unwrap() });
        let client = reqwest::Client::new();

        // 1. Add 1 custom secret
        let added: Value = client
            .post(format!("http://{addr}/v1/config"))
            .bearer_auth(&token)
            .json(&json!({
                "privacy": { "customSecrets": ["INTERNAL-SECRET-TOKEN-99"] }
            }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(
            added
                .pointer("/privacy/customSecretCount")
                .and_then(Value::as_u64),
            Some(1)
        );

        // 2. Omitting customSecrets preserves existing list
        let preserved: Value = client
            .post(format!("http://{addr}/v1/config"))
            .bearer_auth(&token)
            .json(&json!({ "cooldownSecs": 30, "privacy": { "enabled": true } }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(
            preserved
                .pointer("/privacy/customSecretCount")
                .and_then(Value::as_u64),
            Some(1)
        );

        // 3. Explicitly sending customSecrets: [] clears them!
        let cleared: Value = client
            .post(format!("http://{addr}/v1/config"))
            .bearer_auth(&token)
            .json(&json!({ "privacy": { "customSecrets": [] } }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(
            cleared
                .pointer("/privacy/customSecretCount")
                .and_then(Value::as_u64),
            Some(0)
        );

        let fetched: Value = client
            .get(format!("http://{addr}/v1/config"))
            .bearer_auth(&token)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(
            fetched
                .pointer("/privacy/customSecretCount")
                .and_then(Value::as_u64),
            Some(0)
        );
    }

    #[tokio::test]
    async fn issue_2169_sessions_enforce_bounded_lru_eviction() {
        let set = providers::ProviderSet {
            items: vec![providers::local_provider()],
            active: "local".into(),
        };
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
        core.turn(run_local("s1", "hello 1 again"))
            .await
            .expect("s1 touch");
        core.turn(run_local("s3", "hello 3")).await.expect("s3");

        let sessions = core.inner.sessions.read().await;
        assert_eq!(
            sessions.len(),
            2,
            "sessions must stay bounded by max_sessions"
        );
        assert!(
            sessions.contains("s1"),
            "recently accessed s1 should be retained"
        );
        assert!(sessions.contains("s3"), "newest s3 should be retained");
        assert!(
            !sessions.contains("s2"),
            "least-recently-used s2 should be evicted"
        );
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
        let old_guard =
            CancelGuard::register(&cancels, "sess-shared".into(), Arc::clone(&old_token));
        let new_guard =
            CancelGuard::register(&cancels, "sess-shared".into(), Arc::clone(&new_token));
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

    #[tokio::test]
    async fn issue_3171_clear_secret_clears_live_provider_immediately_over_http() {
        let seen_auth = Arc::new(Mutex::new(Vec::<Option<String>>::new()));
        let seen_auth_clone = seen_auth.clone();
        let mock_upstream = Router::new().route(
            "/v1/models",
            get(move |headers: axum::http::HeaderMap| {
                let seen_auth_clone = seen_auth_clone.clone();
                async move {
                    let auth = headers
                        .get(header::AUTHORIZATION)
                        .and_then(|v| v.to_str().ok())
                        .map(str::to_string);
                    seen_auth_clone.lock().unwrap().push(auth);
                    Json(json!({ "data": [{ "id": "demo-v2" }] }))
                }
            }),
        );
        let up_l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let up_addr = up_l.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(up_l, mock_upstream).await.unwrap() });
        let base_url = format!("http://{up_addr}/v1");

        let core = AgentCore::from_providers(ProviderSet {
            items: vec![providers::local_provider()],
            active: "local".into(),
        });
        let token = core.auth_token().to_string();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, core.router()).await.unwrap() });
        let client = reqwest::Client::new();

        // 1. Save single-key and multi-key providers.
        assert_eq!(
            client
                .post(format!("http://{addr}/v1/providers"))
                .bearer_auth(&token)
                .json(&json!({
                    "id": "api-demo",
                    "name": "Demo API",
                    "kind": "api",
                    "base_url": base_url,
                    "model": "demo-v1",
                    "secret": "sk-live-secret-1111",
                    "wire": "openai_chat"
                }))
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::OK
        );
        assert_eq!(
            client
                .post(format!("http://{addr}/v1/providers"))
                .bearer_auth(&token)
                .json(&json!({
                    "id": "api-pool",
                    "name": "Pool API",
                    "kind": "api",
                    "base_url": base_url,
                    "model": "pool-v1",
                    "secret": "sk-pool-1",
                    "secrets": ["sk-pool-1", "sk-pool-2"],
                    "wire": "openai_chat"
                }))
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::OK
        );

        let initial: Value = client
            .get(format!("http://{addr}/v1/providers"))
            .bearer_auth(&token)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let find_provider = |body: &Value, id: &str| {
            body["providers"]
                .as_array()
                .unwrap()
                .iter()
                .find(|p| p["id"].as_str() == Some(id))
                .unwrap()
                .clone()
        };
        assert_eq!(find_provider(&initial, "api-demo")["has_secret"], true);
        assert_eq!(find_provider(&initial, "api-demo")["key_count"], 1);
        assert_eq!(find_provider(&initial, "api-pool")["has_secret"], true);
        assert_eq!(find_provider(&initial, "api-pool")["key_count"], 2);

        // 2. Call POST /v1/providers with clear_secret: true on both providers.
        for (id, name, model) in [
            ("api-demo", "Demo API", "demo-v2"),
            ("api-pool", "Pool API", "pool-v2"),
        ] {
            assert_eq!(
                client
                    .post(format!("http://{addr}/v1/providers"))
                    .bearer_auth(&token)
                    .json(&json!({
                        "id": id,
                        "name": name,
                        "kind": "api",
                        "base_url": base_url,
                        "model": model,
                        "secret": "",
                        "clear_secret": true,
                        "wire": "openai_chat"
                    }))
                    .send()
                    .await
                    .unwrap()
                    .status(),
                StatusCode::OK
            );
        }

        // 3. Same live process must immediately report has_secret=false, key_count=0!
        let after_clear: Value = client
            .get(format!("http://{addr}/v1/providers"))
            .bearer_auth(&token)
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(find_provider(&after_clear, "api-demo")["has_secret"], false);
        assert_eq!(find_provider(&after_clear, "api-demo")["key_count"], 0);
        assert_eq!(find_provider(&after_clear, "api-pool")["has_secret"], false);
        assert_eq!(find_provider(&after_clear, "api-pool")["key_count"], 0);

        // 4. Live upstream call using providerId must no longer send the cleared secret.
        assert_eq!(
            client
                .post(format!("http://{addr}/v1/providers/models"))
                .bearer_auth(&token)
                .json(&json!({ "providerId": "api-demo" }))
                .send()
                .await
                .unwrap()
                .status(),
            StatusCode::OK
        );
        assert_eq!(seen_auth.lock().unwrap().as_slice(), &[None]);
    }
}
