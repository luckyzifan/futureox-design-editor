//! High-performance multi-protocol SSE streaming LLM step engine.
//!
//! Runs natively in Tokio (never blocking the Electron main thread) using
//! `reqwest::Response::chunk()` and emits typed SSE events (`meta`, `delta`,
//! `reasoning`, `tool_call`, `usage`, `done`, `error`) over `axum::response::Sse`.
//!
//! Supports all 4 wire protocols:
//! - OpenAI Chat Completions (`POST {base}/chat/completions`)
//! - OpenAI Responses (`POST {base}/responses`)
//! - Anthropic Messages (`POST {base}/v1/messages`)
//! - Google Gemini (`POST {base}/models/{model}:streamGenerateContent?alt=sse`)
//!
//! Includes sequential multi-key failover (401/402/403/429 before first byte),
//! CC Switch database resolution, multimodal image attachments, and provider
//! quirks (`maxTools`, `dropParams`, `reasoningPassback`, `extraBody`) adapted
//! from Cookieboty/nomi-ai (MIT License, Copyright (c) 2026 Cookieboty and contributors).

use std::borrow::Cow;
use std::collections::{BTreeMap, HashMap};
use std::convert::Infallible;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::task::{Context, Poll};
use std::time::Instant;

use axum::response::sse::Event;
use futures_core::Stream;
use serde::{Deserialize, Serialize};
use serde_json::{json, value::RawValue, Value};
use tokio::sync::{mpsc, RwLock};

use crate::presets::ProviderQuirks;
use crate::privacy::{is_local_url, mask_json_value, mask_text_cow, restore_full, restore_json_value, MaskedText, PrivacyConfig, StreamRestorer};
use crate::providers::{
    anthropic_url_opts, chat_url_opts, gemini_url, responses_url, Provider, ProviderKind, Wire,
};
use crate::router::{CooldownTracker, GatewayConfig};
use crate::usage::{estimate_cost_usd, now_ms, UsageCallRecord, UsageLedger};

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageAttachment {
    pub mime_type: String,
    /// Raw base64 payload (without `data:...;base64,` prefix) or full data URL.
    /// Shared behind an `Arc` so masking/failover clones of a request never copy
    /// a multi-megabyte image payload; only the refcount moves.
    pub data: Arc<str>,
}

impl ImageAttachment {
    fn clean_base64(&self) -> (&str, &str) {
        if let Some(rest) = self.data.strip_prefix("data:") {
            if let Some((meta, payload)) = rest.split_once(",") {
                let mime = meta.split(';').next().filter(|m| !m.is_empty()).unwrap_or(&self.mime_type);
                return (mime, payload);
            }
        }
        let mime = if self.mime_type.is_empty() { "image/png" } else { self.mime_type.as_str() };
        (mime, self.data.as_ref())
    }

    fn as_data_url(&self) -> String {
        if self.data.starts_with("data:") {
            self.data.to_string()
        } else {
            let (mime, b64) = self.clean_base64();
            format!("data:{mime};base64,{b64}")
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamToolCall {
    pub id: String,
    pub name: String,
    pub arguments: Value,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatMessage {
    /// `"user"` | `"assistant"` | `"tool"` | `"system"`
    pub role: String,
    #[serde(default)]
    pub content: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reasoning: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<ImageAttachment>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tool_calls: Vec<StreamToolCall>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tool_name: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolSpec {
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_object_schema")]
    pub input_schema: Value,
}

fn default_object_schema() -> Value {
    json!({ "type": "object", "properties": {} })
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatStreamRequest {
    pub session_id: String,
    #[serde(default)]
    pub provider_id: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub system: String,
    #[serde(default)]
    pub messages: Vec<ChatMessage>,
    #[serde(default)]
    pub tools: Vec<ToolSpec>,
    #[serde(default)]
    pub temperature: Option<f64>,
    #[serde(default)]
    pub max_tokens: Option<u32>,
    #[serde(default)]
    pub thinking: Option<bool>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StreamUsage {
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub total_tokens: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cache_read_tokens: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cache_write_tokens: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum StreamEvent {
    Meta {
        provider: String,
        model: String,
        wire: Wire,
        key_index: usize,
        #[serde(skip_serializing_if = "Option::is_none")]
        fallback_from: Option<String>,
        #[serde(default, skip_serializing_if = "is_zero_usize")]
        redacted_count: usize,
    },
    Delta {
        text: String,
    },
    Reasoning {
        text: String,
    },
    ToolCall {
        id: String,
        name: String,
        arguments: Value,
    },
    Usage {
        usage: StreamUsage,
    },
    Done {
        finish_reason: String,
        text: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        reasoning: Option<String>,
        tool_calls: Vec<StreamToolCall>,
        #[serde(skip_serializing_if = "Option::is_none")]
        usage: Option<StreamUsage>,
    },
    Error {
        code: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        status: Option<u16>,
        message: String,
    },
}

fn is_zero_usize(v: &usize) -> bool {
    *v == 0
}

fn json_object<const N: usize>(entries: [(&str, Value); N]) -> Value {
    let mut map = serde_json::Map::new();
    for (key, value) in entries {
        map.insert(key.to_string(), value);
    }
    Value::Object(map)
}

fn raw_error_message(raw: &RawValue) -> Option<String> {
    serde_json::from_str::<Value>(raw.get())
        .ok()?
        .get("message")?
        .as_str()
        .map(str::to_string)
}

/// Thin zero-dependency `futures_core::Stream` adapter over a Tokio mpsc receiver.
pub struct SseChannelStream {
    rx: mpsc::Receiver<Result<Event, Infallible>>,
}

impl SseChannelStream {
    pub fn new(rx: mpsc::Receiver<Result<Event, Infallible>>) -> Self {
        Self { rx }
    }
}

impl Stream for SseChannelStream {
    type Item = Result<Event, Infallible>;

    fn poll_next(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Option<Self::Item>> {
        self.rx.poll_recv(cx)
    }
}

async fn emit(tx: &mpsc::Sender<StreamEvent>, ev: StreamEvent) -> bool {
    tx.send(ev).await.is_ok()
}

async fn emit_sse(tx: &mpsc::Sender<Result<Event, Infallible>>, ev: &StreamEvent) -> bool {
    let Ok(data) = serde_json::to_string(ev) else {
        return false;
    };
    tx.send(Ok(Event::default().data(data))).await.is_ok()
}

fn is_failover_status(status: u16) -> bool {
    matches!(status, 401 | 402 | 403 | 429)
}

fn format_http_error(status: u16, detail: &str) -> (String, String) {
    let (code, head) = match status {
        401 => ("unauthorized", "模型服务拒绝访问（HTTP 401），请检查 API Key"),
        402 => ("billing", "账户余额不足或套餐额度已用尽（HTTP 402）"),
        403 => ("forbidden", "无权限访问该模型或套餐端点（HTTP 403）"),
        404 => ("not_found", "接口路径或模型不存在（HTTP 404），请检查协议与地址"),
        429 => ("rate_limited", "模型服务限流（HTTP 429）"),
        503 => ("unavailable", "模型服务暂时不可用（HTTP 503）"),
        _ => ("http_error", "模型服务返回错误"),
    };
    let snippet = detail.trim();
    let msg = if snippet.is_empty() {
        format!("{head}（HTTP {status}）。")
    } else {
        format!("{head}：{}", snippet.chars().take(280).collect::<String>())
    };
    (code.to_string(), msg)
}

fn extract_upstream_error_detail(body: &str) -> String {
    if let Ok(val) = serde_json::from_str::<Value>(body) {
        if let Some(msg) = val
            .pointer("/error/message")
            .or_else(|| val.get("message"))
            .or_else(|| val.pointer("/error/msg"))
            .or_else(|| val.get("detail"))
            .and_then(Value::as_str)
        {
            return msg.to_string();
        }
    }
    body.trim().chars().take(240).collect()
}

/// Masks secrets across outbound request fields (system, messages, tool arguments).
fn mask_request_for_cloud(
    request: &ChatStreamRequest,
    cfg: &PrivacyConfig,
    known_secrets: &[String],
    salt: u64,
) -> (ChatStreamRequest, HashMap<String, String>, usize, Vec<String>) {
    let mut masked = request.clone();
    let mut restore_map: HashMap<String, String> = HashMap::new();
    let mut redacted_count = 0usize;
    let mut blocked_kinds: Vec<String> = Vec::new();

    {
        let mut apply = |s: &mut String| {
            if s.len() < 8 {
                return;
            }
            let MaskedText { text, hits, blocked_kinds: kinds, restore_map: map } =
                mask_text_cow(s, cfg, known_secrets, salt);
            if !hits.is_empty() {
                *s = text.into_owned();
                redacted_count += hits.len();
                restore_map.extend(map);
                for k in kinds {
                    if !blocked_kinds.contains(&k) {
                        blocked_kinds.push(k);
                    }
                }
            }
        };

        apply(&mut masked.system);
        for msg in &mut masked.messages {
            apply(&mut msg.content);
            if let Some(ref mut r) = msg.reasoning {
                apply(r);
            }
        }
    }
    for msg in &mut masked.messages {
        for tc in &mut msg.tool_calls {
            redacted_count += mask_json_value(
                &mut tc.arguments,
                cfg,
                known_secrets,
                salt,
                &mut restore_map,
                &mut blocked_kinds,
            );
        }
    }
    (masked, restore_map, redacted_count, blocked_kinds)
}

fn json_value_has_secret(
    value: &Value,
    cfg: &PrivacyConfig,
    known_secrets: &[String],
    salt: u64,
) -> bool {
    match value {
        Value::String(s) => s.len() >= 8 && !mask_text_cow(s, cfg, known_secrets, salt).hits.is_empty(),
        Value::Array(items) => items
            .iter()
            .any(|item| json_value_has_secret(item, cfg, known_secrets, salt)),
        Value::Object(map) => map
            .values()
            .any(|value| json_value_has_secret(value, cfg, known_secrets, salt)),
        _ => false,
    }
}

fn request_needs_mask(
    request: &ChatStreamRequest,
    cfg: &PrivacyConfig,
    known_secrets: &[String],
    salt: u64,
) -> bool {
    if !cfg.enabled {
        return false;
    }
    let text_needs = |s: &str| s.len() >= 8 && !mask_text_cow(s, cfg, known_secrets, salt).hits.is_empty();
    if text_needs(&request.system) {
        return true;
    }
    for msg in &request.messages {
        if text_needs(&msg.content) {
            return true;
        }
        if let Some(reasoning) = msg.reasoning.as_deref() {
            if text_needs(reasoning) {
                return true;
            }
        }
        if msg
            .tool_calls
            .iter()
            .any(|tc| json_value_has_secret(&tc.arguments, cfg, known_secrets, salt))
        {
            return true;
        }
    }
    false
}

/// Masks an outbound request. Clean requests reuse the shared `Arc` without
/// cloning the whole transcript and its tool-call JSON trees.
fn mask_request_for_cloud_arc(
    request: Arc<ChatStreamRequest>,
    cfg: &PrivacyConfig,
    known_secrets: &[String],
    salt: u64,
) -> (Arc<ChatStreamRequest>, HashMap<String, String>, usize, Vec<String>) {
    if !request_needs_mask(&request, cfg, known_secrets, salt) {
        return (request, HashMap::new(), 0, Vec::new());
    }
    let (masked, restore_map, redacted_count, blocked_kinds) =
        mask_request_for_cloud(&request, cfg, known_secrets, salt);
    (Arc::new(masked), restore_map, redacted_count, blocked_kinds)
}

fn is_cross_provider_fallback_error(code: &str, status: Option<u16>) -> bool {
    if matches!(code, "network" | "timeout" | "rate_limited" | "unavailable" | "unauthorized" | "billing" | "forbidden") {
        return true;
    }
    matches!(status, Some(401 | 402 | 403 | 429 | 500 | 502 | 503 | 504))
}

/// Runs a routed streaming step across the configured fallback chain with
/// outbound secret redaction, return-stream restoration, cooldown tracking, and
/// local usage/cost recording.
#[allow(clippy::too_many_arguments)]
pub async fn run_routed_stream_step(
    http: reqwest::Client,
    candidates: Vec<Provider>,
    request: ChatStreamRequest,
    cancel: Arc<AtomicBool>,
    switch_db: std::path::PathBuf,
    config: GatewayConfig,
    known_secrets: Vec<String>,
    privacy_salt: u64,
    cooldowns: Arc<RwLock<CooldownTracker>>,
    usage_ledger: Arc<RwLock<UsageLedger>>,
    tx: mpsc::Sender<Result<Event, Infallible>>,
) {
    if candidates.is_empty() {
        let _ = emit_sse(&tx, &StreamEvent::Error {
            code: "not_configured".into(),
            status: None,
            message: "没有可用的模型连接，请先在设置中配置或启用一个模型。".into(),
        }).await;
        return;
    }

    let primary_name = candidates[0].name.clone();
    let total_candidates = candidates.len();
    // Share one request across every fallback candidate. Image payloads live
    // behind `Arc<str>`, so masking clones never copy the base64 bytes.
    let request = Arc::new(request);

    for (cand_idx, candidate) in candidates.into_iter().enumerate() {
        if cancel.load(Ordering::Relaxed) {
            let _ = emit_sse(&tx, &StreamEvent::Error {
                code: "cancelled".into(),
                status: None,
                message: "已停止生成。".into(),
            }).await;
            return;
        }

        let started = Instant::now();
        let fallback_from = if cand_idx > 0 { Some(primary_name.clone()) } else { None };
        let (resolved_candidate, via_proxy) = if candidate.kind == ProviderKind::CcSwitch {
            let resolved_list = crate::ccswitch::candidate_providers_with_meta(&candidate, &switch_db).await;
            match resolved_list.into_iter().next() {
                Some(entry) => (entry.provider, entry.via_proxy),
                None => {
                    let msg = "未找到可用的 CC Switch 上游配置（需要有效的地址和密钥）。".to_string();
                    if cand_idx + 1 < total_candidates && !cancel.load(Ordering::Relaxed) {
                        cooldowns.write().await.mark(&candidate.id, config.cooldown_secs, msg);
                        continue;
                    }
                    let _ = emit_sse(&tx, &StreamEvent::Error {
                        code: "not_configured".into(),
                        status: None,
                        message: msg,
                    }).await;
                    return;
                }
            }
        } else {
            (candidate.clone(), false)
        };

        let effective_base = resolved_candidate.base_for_wire(resolved_candidate.wire);
        let is_local_target = resolved_candidate.kind == ProviderKind::Local
            || (!via_proxy && config.privacy.skip_localhost && is_local_url(effective_base));

        let (effective_req, restore_map, redacted_count) = if config.privacy.enabled && !is_local_target {
            // Secret-redaction scanning is CPU-heavy (it walks every outbound
            // string); run it on the blocking pool, off the async workers.
            let req = Arc::clone(&request);
            let cfg = config.privacy.clone();
            let mut secrets = known_secrets.clone();
            for s in resolved_candidate.effective_secrets() {
                if s.len() >= 8 && !secrets.iter().any(|existing| existing == &s) {
                    secrets.push(s);
                }
            }
            let masked = tokio::task::spawn_blocking(move || {
                mask_request_for_cloud_arc(req, &cfg, &secrets, privacy_salt)
            })
            .await;
            let (masked_req, rmap, rcount, blocked) = match masked {
                Ok(out) => out,
                Err(e) => {
                    let _ = emit_sse(&tx, &StreamEvent::Error {
                        code: "internal".into(),
                        status: None,
                        message: format!("外发保护处理失败：{e}"),
                    }).await;
                    return;
                }
            };
            if !blocked.is_empty() {
                let msg = format!(
                    "外发保护已拦截：检测到设为拦截的敏感凭据（{}），请求未发往云端。可在「设置 → 路由与外发保护」调整动作。",
                    blocked.join(" / ")
                );
                usage_ledger.write().await.record(UsageCallRecord {
                    id: uuid::Uuid::new_v4().to_string(),
                    at_ms: now_ms(),
                    provider_id: candidate.id.clone(),
                    provider_name: resolved_candidate.name.clone(),
                    model: request.model.clone().filter(|m| !m.is_empty()).unwrap_or_else(|| resolved_candidate.model.clone()),
                    wire: resolved_candidate.wire,
                    coding_plan: resolved_candidate.coding_plan,
                    input_tokens: 0,
                    output_tokens: 0,
                    cache_read_tokens: 0,
                    cache_write_tokens: 0,
                    total_tokens: 0,
                    estimated_cost_usd: 0.0,
                    duration_ms: started.elapsed().as_millis() as u64,
                    ok: false,
                    error: Some(msg.clone()),
                    fallback_from,
                    redacted_count: rcount,
                });
                let _ = emit_sse(&tx, &StreamEvent::Error {
                    code: "privacy_blocked".into(),
                    status: Some(400),
                    message: msg,
                }).await;
                return;
            }
            (masked_req, rmap, rcount)
        } else {
            (Arc::clone(&request), HashMap::new(), 0)
        };

        let (inner_tx, mut inner_rx) = mpsc::channel::<StreamEvent>(64);
        let http_clone = http.clone();
        let cand_clone = resolved_candidate.clone();
        let cancel_clone = Arc::clone(&cancel);
        let db_clone = switch_db.clone();
        tokio::spawn(async move {
            run_provider_events(http_clone, cand_clone, effective_req, cancel_clone, db_clone, inner_tx).await;
        });

        let should_restore = config.privacy.restore_on_return && !restore_map.is_empty();
        let mut delta_restorer = StreamRestorer::new(if should_restore { restore_map.clone() } else { HashMap::new() });
        let mut pending_meta: Option<StreamEvent> = None;
        let mut emitted_content = false;
        let mut final_usage: Option<StreamUsage> = None;
        let mut used_model = request.model.clone().filter(|m| !m.is_empty()).unwrap_or_else(|| resolved_candidate.model.clone());
        let mut step_failed: Option<(String, Option<u16>, String)> = None;

        while let Some(ev) = inner_rx.recv().await {
            match ev {
                StreamEvent::Meta { provider, model, wire, key_index, .. } => {
                    used_model = model.clone();
                    pending_meta = Some(StreamEvent::Meta {
                        provider,
                        model,
                        wire,
                        key_index,
                        fallback_from: fallback_from.clone(),
                        redacted_count,
                    });
                }
                StreamEvent::Delta { text } => {
                    if let Some(meta) = pending_meta.take() {
                        let _ = emit_sse(&tx, &meta).await;
                    }
                    emitted_content = true;
                    let restored = if should_restore { delta_restorer.push_owned(text) } else { text };
                    if !restored.is_empty() {
                        let _ = emit_sse(&tx, &StreamEvent::Delta { text: restored }).await;
                    }
                }
                StreamEvent::Reasoning { text } => {
                    if let Some(meta) = pending_meta.take() {
                        let _ = emit_sse(&tx, &meta).await;
                    }
                    emitted_content = true;
                    let _ = emit_sse(&tx, &StreamEvent::Reasoning { text }).await;
                }
                StreamEvent::ToolCall { id, name, mut arguments } => {
                    if let Some(meta) = pending_meta.take() {
                        let _ = emit_sse(&tx, &meta).await;
                    }
                    emitted_content = true;
                    if should_restore {
                        restore_json_value(&mut arguments, &restore_map);
                    }
                    let _ = emit_sse(&tx, &StreamEvent::ToolCall { id, name, arguments }).await;
                }
                StreamEvent::Usage { usage } => {
                    final_usage = Some(usage.clone());
                    let _ = emit_sse(&tx, &StreamEvent::Usage { usage }).await;
                }
                StreamEvent::Done { finish_reason, text, reasoning, tool_calls, usage } => {
                    if let Some(meta) = pending_meta.take() {
                        let _ = emit_sse(&tx, &meta).await;
                    }
                    if should_restore {
                        let tail = delta_restorer.flush();
                        if !tail.is_empty() {
                            let _ = emit_sse(&tx, &StreamEvent::Delta { text: tail }).await;
                        }
                    }
                    if let Some(u) = &usage {
                        final_usage = Some(u.clone());
                    }
                    let final_text = if should_restore { restore_full(&text, &restore_map) } else { text };
                    let final_calls = if should_restore {
                        tool_calls
                            .into_iter()
                            .map(|mut tc| {
                                restore_json_value(&mut tc.arguments, &restore_map);
                                tc
                            })
                            .collect()
                    } else {
                        tool_calls
                    };
                    let _ = emit_sse(&tx, &StreamEvent::Done {
                        finish_reason,
                        text: final_text,
                        reasoning,
                        tool_calls: final_calls,
                        usage,
                    }).await;
                }
                StreamEvent::Error { code, status, message } => {
                    step_failed = Some((code, status, message));
                }
            }
        }

        let duration_ms = started.elapsed().as_millis() as u64;
        let u = final_usage.clone().unwrap_or_default();
        let cost = estimate_cost_usd(
            &used_model,
            u.input_tokens,
            u.output_tokens,
            u.cache_read_tokens.unwrap_or(0),
            candidate.coding_plan,
        );

        if let Some((code, status, message)) = step_failed {
            let can_fallback = !emitted_content
                && cand_idx + 1 < total_candidates
                && !cancel.load(Ordering::Relaxed)
                && is_cross_provider_fallback_error(&code, status);

            usage_ledger.write().await.record(UsageCallRecord {
                id: uuid::Uuid::new_v4().to_string(),
                at_ms: now_ms(),
                provider_id: candidate.id.clone(),
                provider_name: candidate.name.clone(),
                model: used_model,
                wire: candidate.wire,
                coding_plan: candidate.coding_plan,
                input_tokens: u.input_tokens,
                output_tokens: u.output_tokens,
                cache_read_tokens: u.cache_read_tokens.unwrap_or(0),
                cache_write_tokens: u.cache_write_tokens.unwrap_or(0),
                total_tokens: u.total_tokens,
                estimated_cost_usd: cost,
                duration_ms,
                ok: false,
                error: Some(message.clone()),
                fallback_from,
                redacted_count,
            });

            if can_fallback {
                cooldowns.write().await.mark(&candidate.id, config.cooldown_secs, message);
                continue;
            }
            let _ = emit_sse(&tx, &StreamEvent::Error { code, status, message }).await;
            return;
        }

        // Success: clear any stale cooldown & record usage
        cooldowns.write().await.clear(&candidate.id);
        usage_ledger.write().await.record(UsageCallRecord {
            id: uuid::Uuid::new_v4().to_string(),
            at_ms: now_ms(),
            provider_id: candidate.id.clone(),
            provider_name: candidate.name.clone(),
            model: used_model,
            wire: candidate.wire,
            coding_plan: candidate.coding_plan,
            input_tokens: u.input_tokens,
            output_tokens: u.output_tokens,
            cache_read_tokens: u.cache_read_tokens.unwrap_or(0),
            cache_write_tokens: u.cache_write_tokens.unwrap_or(0),
            total_tokens: u.total_tokens,
            estimated_cost_usd: cost,
            duration_ms,
            ok: true,
            error: None,
            fallback_from,
            redacted_count,
        });
        return;
    }
}

/// Runs one streaming model step with multi-key failover, emitting SSE events into `tx`.
pub async fn run_stream_step(
    http: reqwest::Client,
    provider: Provider,
    request: ChatStreamRequest,
    cancel: Arc<AtomicBool>,
    switch_db: std::path::PathBuf,
    tx: mpsc::Sender<Result<Event, Infallible>>,
) {
    let (inner_tx, mut inner_rx) = mpsc::channel::<StreamEvent>(64);
    tokio::spawn(async move {
        run_provider_events(http, provider, Arc::new(request), cancel, switch_db, inner_tx).await;
    });
    while let Some(ev) = inner_rx.recv().await {
        if !emit_sse(&tx, &ev).await {
            break;
        }
    }
}

async fn run_provider_events(
    http: reqwest::Client,
    provider: Provider,
    request: Arc<ChatStreamRequest>,
    cancel: Arc<AtomicBool>,
    switch_db: std::path::PathBuf,
    tx: mpsc::Sender<StreamEvent>,
) {
    let resolved = if provider.kind == ProviderKind::CcSwitch {
        let candidates = crate::ccswitch::candidate_providers(&provider, &switch_db).await;
        match candidates.into_iter().next() {
            Some(candidate) => candidate,
            None => {
                let _ = emit(&tx, StreamEvent::Error {
                    code: "not_configured".into(),
                    status: None,
                    message: "未找到可用的 CC Switch 上游配置（需要有效的地址和密钥）。".into(),
                }).await;
                return;
            }
        }
    } else {
        provider
    };

    if resolved.kind == ProviderKind::Local || resolved.base_for_wire(resolved.wire).trim().is_empty() {
        let _ = emit(&tx, StreamEvent::Error {
            code: "local_mode".into(),
            status: None,
            message: "当前处于本机规则模式，请在设置中配置或启用一个云端/本地模型以使用实时流式对话与 MCP 工具调用。".into(),
        }).await;
        return;
    }

    let model = request
        .model
        .as_deref()
        .map(str::trim)
        .filter(|m| !m.is_empty())
        .unwrap_or(&resolved.model)
        .to_string();

    if model.is_empty() {
        let _ = emit(&tx, StreamEvent::Error {
            code: "invalid_model".into(),
            status: None,
            message: "未指定模型名称，请先在模型选择器或设置中填写模型 ID。".into(),
        }).await;
        return;
    }

    let quirks = resolved.effective_quirks();
    let tools: &[ToolSpec] = match quirks.max_tools {
        Some(limit) if request.tools.len() > limit => &request.tools[..limit],
        _ => &request.tools,
    };

    let keys = resolved.effective_secrets();
    let total_keys = keys.len();

    for (key_index, secret) in keys.into_iter().enumerate() {
        if cancel.load(Ordering::Relaxed) {
            let _ = emit(&tx, StreamEvent::Error {
                code: "cancelled".into(),
                status: None,
                message: "已停止生成。".into(),
            }).await;
            return;
        }

        let wire = resolved.wire;
        let result = match wire {
            Wire::OpenaiChat => {
                stream_openai_chat(&http, &resolved, &model, &secret, key_index, &request, tools, &quirks, &cancel, &tx).await
            }
            Wire::OpenaiResponses => {
                stream_openai_responses(&http, &resolved, &model, &secret, key_index, &request, tools, &quirks, &cancel, &tx).await
            }
            Wire::Anthropic => {
                stream_anthropic(&http, &resolved, &model, &secret, key_index, &request, tools, &quirks, &cancel, &tx).await
            }
            Wire::Gemini => {
                stream_gemini(&http, &resolved, &model, &secret, key_index, &request, tools, &quirks, &cancel, &tx).await
            }
        };

        match result {
            Ok(()) => return,
            Err(StepError { status, code, message, emitted_any }) => {
                let has_more_keys = key_index + 1 < total_keys;
                let can_failover = !emitted_any
                    && has_more_keys
                    && !cancel.load(Ordering::Relaxed)
                    && status.is_some_and(is_failover_status);
                if can_failover {
                    continue;
                }
                let _ = emit(&tx, StreamEvent::Error { code, status, message }).await;
                return;
            }
        }
    }
}

struct StepError {
    status: Option<u16>,
    code: String,
    message: String,
    emitted_any: bool,
}

impl StepError {
    fn transport(err: reqwest::Error, emitted_any: bool) -> Self {
        if err.is_timeout() {
            Self {
                status: None,
                code: "timeout".into(),
                message: "模型服务响应超时，请稍后重试。".into(),
                emitted_any,
            }
        } else {
            Self {
                status: None,
                code: "network".into(),
                message: format!("无法连接模型服务：{err}"),
                emitted_any,
            }
        }
    }
}

fn apply_quirks_to_body(body: &mut Value, wire: Wire, quirks: &ProviderQuirks) {
    if let Some(obj) = body.as_object_mut() {
        for drop in &quirks.drop_params {
            obj.remove(drop);
        }
        if let Some(extra) = quirks.extra_body.get(wire.key()).and_then(Value::as_object) {
            for (k, v) in extra {
                obj.insert(k.clone(), v.clone());
            }
        }
    }
}

fn attach_custom_headers(mut req: reqwest::RequestBuilder, headers: &HashMap<String, String>) -> reqwest::RequestBuilder {
    for (k, v) in headers {
        if !k.trim().is_empty() && !k.eq_ignore_ascii_case("authorization") && !k.eq_ignore_ascii_case("x-api-key") {
            req = req.header(k.trim(), v.trim());
        }
    }
    req
}

// ============================================================================
// 1. OpenAI Chat Completions Streaming
// ============================================================================

fn openai_chat_tool_call_value(id: &str, name: &str, arguments: &Value) -> Value {
    let function = json_object([
        ("name", Value::String(name.to_string())),
        ("arguments", Value::String(arguments.to_string())),
    ]);
    json_object([
        ("id", Value::String(id.to_string())),
        ("type", Value::String("function".into())),
        ("function", function),
    ])
}

fn openai_chat_image_part(img: &ImageAttachment) -> Value {
    json_object([
        ("type", Value::String("image_url".into())),
        ("image_url", json_object([("url", Value::String(img.as_data_url()))])),
    ])
}

fn build_openai_chat_messages(system: &str, messages: &[ChatMessage], reasoning_passback: bool) -> Vec<Value> {
    let mut out = Vec::new();
    if !system.trim().is_empty() {
        out.push(json_object([
            ("role", Value::String("system".into())),
            ("content", Value::String(system.to_string())),
        ]));
    }
    for msg in messages {
        match msg.role.as_str() {
            "system" => {
                out.push(json_object([
                    ("role", Value::String("system".into())),
                    ("content", Value::String(msg.content.clone())),
                ]));
            }
            "user" => {
                if msg.images.is_empty() {
                    out.push(json_object([
                        ("role", Value::String("user".into())),
                        ("content", Value::String(msg.content.clone())),
                    ]));
                } else {
                    let mut parts = Vec::new();
                    if !msg.content.is_empty() {
                        parts.push(json_object([
                            ("type", Value::String("text".into())),
                            ("text", Value::String(msg.content.clone())),
                        ]));
                    }
                    for img in &msg.images {
                        parts.push(openai_chat_image_part(img));
                    }
                    out.push(json_object([
                        ("role", Value::String("user".into())),
                        ("content", Value::Array(parts)),
                    ]));
                }
            }
            "assistant" => {
                let mut entry = serde_json::Map::new();
                entry.insert("role".into(), Value::String("assistant".into()));
                entry.insert(
                    "content".into(),
                    if msg.content.is_empty() && !msg.tool_calls.is_empty() {
                        Value::Null
                    } else {
                        Value::String(msg.content.clone())
                    },
                );
                if !msg.tool_calls.is_empty() {
                    let calls = msg
                        .tool_calls
                        .iter()
                        .map(|call| openai_chat_tool_call_value(&call.id, &call.name, &call.arguments))
                        .collect();
                    entry.insert("tool_calls".into(), Value::Array(calls));
                }
                if reasoning_passback {
                    if let Some(reasoning) = &msg.reasoning {
                        if !reasoning.is_empty() {
                            entry.insert("reasoning_content".into(), Value::String(reasoning.clone()));
                        }
                    }
                }
                out.push(Value::Object(entry));
            }
            "tool" => {
                out.push(json_object([
                    ("role", Value::String("tool".into())),
                    (
                        "tool_call_id",
                        Value::String(msg.tool_call_id.clone().unwrap_or_else(|| "call".into())),
                    ),
                    ("content", Value::String(msg.content.clone())),
                ]));
                // If a tool (such as get_screenshot) also produced visual images, follow up
                // with a user multimodal frame so OpenAI-compatible vision models can inspect it.
                if !msg.images.is_empty() {
                    let mut parts = vec![json_object([
                        ("type", Value::String("text".into())),
                        (
                            "text",
                            Value::String(format!(
                                "[Tool {} visual screenshot attached]",
                                msg.tool_name.as_deref().unwrap_or("screenshot")
                            )),
                        ),
                    ])];
                    for img in &msg.images {
                        parts.push(openai_chat_image_part(img));
                    }
                    out.push(json_object([
                        ("role", Value::String("user".into())),
                        ("content", Value::Array(parts)),
                    ]));
                }
            }
            _ => {}
        }
    }
    out
}

#[derive(Default, Deserialize)]
struct OpenAiTokenDetailsWire {
    #[serde(default)]
    cached_tokens: Option<u64>,
}

#[derive(Default, Deserialize)]
struct OpenAiUsageWire {
    #[serde(default)]
    prompt_tokens: Option<u64>,
    #[serde(default)]
    input_tokens: Option<u64>,
    #[serde(default)]
    completion_tokens: Option<u64>,
    #[serde(default)]
    output_tokens: Option<u64>,
    #[serde(default)]
    total_tokens: Option<u64>,
    #[serde(default)]
    prompt_tokens_details: Option<OpenAiTokenDetailsWire>,
    #[serde(default)]
    input_tokens_details: Option<OpenAiTokenDetailsWire>,
}

impl OpenAiUsageWire {
    fn to_stream_usage(&self) -> Option<StreamUsage> {
        let input = self.prompt_tokens.or(self.input_tokens).unwrap_or(0);
        let output = self.completion_tokens.or(self.output_tokens).unwrap_or(0);
        let total = self.total_tokens.unwrap_or(input + output);
        if input == 0 && output == 0 && total == 0 {
            return None;
        }
        let cache_read = match (&self.prompt_tokens_details, &self.input_tokens_details) {
            (Some(details), _) => details.cached_tokens,
            (None, Some(details)) => details.cached_tokens,
            (None, None) => None,
        };
        Some(StreamUsage {
            input_tokens: input,
            output_tokens: output,
            total_tokens: total,
            cache_read_tokens: cache_read,
            cache_write_tokens: None,
        })
    }
}

#[derive(Deserialize)]
struct OpenAiChatChunk<'a> {
    #[serde(default, borrow)]
    choices: Option<Vec<OpenAiChatChoice<'a>>>,
    #[serde(default)]
    usage: Option<OpenAiUsageWire>,
}

#[derive(Deserialize)]
struct OpenAiChatChoice<'a> {
    #[serde(default, borrow)]
    delta: Option<OpenAiChatDelta<'a>>,
    #[serde(default, borrow)]
    finish_reason: Option<Cow<'a, str>>,
}

#[derive(Deserialize)]
struct OpenAiChatDelta<'a> {
    #[serde(default, borrow)]
    content: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    reasoning_content: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    reasoning: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    tool_calls: Option<Vec<OpenAiToolCallDelta<'a>>>,
}

#[derive(Deserialize)]
struct OpenAiToolCallDelta<'a> {
    #[serde(default)]
    index: Option<u64>,
    #[serde(default, borrow)]
    id: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    function: Option<OpenAiFunctionDelta<'a>>,
}

#[derive(Deserialize)]
struct OpenAiFunctionDelta<'a> {
    #[serde(default, borrow)]
    name: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    arguments: Option<Cow<'a, str>>,
}

#[allow(clippy::too_many_arguments)]
async fn stream_openai_chat(
    http: &reqwest::Client,
    provider: &Provider,
    model: &str,
    secret: &str,
    key_index: usize,
    request: &ChatStreamRequest,
    tools: &[ToolSpec],
    quirks: &ProviderQuirks,
    cancel: &AtomicBool,
    tx: &mpsc::Sender<StreamEvent>,
) -> Result<(), StepError> {
    let url = chat_url_opts(provider.base_for_wire(Wire::OpenaiChat), provider.full_url);
    let messages = build_openai_chat_messages(&request.system, &request.messages, quirks.reasoning_passback);
    let mut body = json_object([
        ("model", Value::String(model.to_string())),
        ("messages", Value::Array(messages)),
        ("stream", Value::Bool(true)),
        ("stream_options", json_object([("include_usage", Value::Bool(true))])),
    ]);
    if let Some(temp) = request.temperature {
        body["temperature"] = Value::from(temp);
    }
    if let Some(max_tokens) = request.max_tokens {
        body["max_tokens"] = Value::from(max_tokens);
    }
    if !tools.is_empty() {
        let tools = tools
            .iter()
            .map(|t| {
                let function = json_object([
                    ("name", Value::String(t.name.clone())),
                    ("description", Value::String(t.description.clone())),
                    ("parameters", t.input_schema.clone()),
                ]);
                json_object([
                    ("type", Value::String("function".into())),
                    ("function", function),
                ])
            })
            .collect();
        body["tools"] = Value::Array(tools);
        body["tool_choice"] = Value::String("auto".into());
    }
    apply_quirks_to_body(&mut body, Wire::OpenaiChat, quirks);

    let mut req = http.post(&url).json(&body);
    if !secret.is_empty() {
        req = req.bearer_auth(secret);
    }
    req = attach_custom_headers(req, &provider.headers);

    let mut resp = req.send().await.map_err(|e| StepError::transport(e, false))?;
    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let text = resp.text().await.unwrap_or_default();
        let detail = extract_upstream_error_detail(&text);
        let (code, message) = format_http_error(status, &detail);
        return Err(StepError { status: Some(status), code, message, emitted_any: false });
    }

    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();

    let _ = emit(tx, StreamEvent::Meta {
        provider: provider.name.clone(),
        model: model.to_string(),
        wire: Wire::OpenaiChat,
        key_index,
        fallback_from: None,
        redacted_count: 0,
    }).await;

    // Graceful fallback if an OpenAI-compatible proxy returns plain JSON instead of SSE.
    if content_type.contains("application/json") && !content_type.contains("event-stream") {
        let val: Value = resp.json().await.map_err(|_| StepError {
            status: None,
            code: "invalid_response".into(),
            message: "模型返回的 JSON 无法解析。".into(),
            emitted_any: false,
        })?;
        let msg = val.pointer("/choices/0/message").cloned().unwrap_or(json!({}));
        let text = msg.get("content").and_then(Value::as_str).unwrap_or("").to_string();
        let reasoning = msg
            .get("reasoning_content")
            .or_else(|| msg.get("reasoning"))
            .and_then(Value::as_str)
            .map(str::to_string)
            .filter(|s| !s.is_empty());
        if let Some(r) = &reasoning {
            let _ = emit(tx, StreamEvent::Reasoning { text: r.clone() }).await;
        }
        if !text.is_empty() {
            let _ = emit(tx, StreamEvent::Delta { text: text.clone() }).await;
        }
        let tool_calls: Vec<StreamToolCall> = msg
            .get("tool_calls")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|item| {
                        let name = item.pointer("/function/name")?.as_str()?.to_string();
                        let id = item.get("id").and_then(Value::as_str).unwrap_or("call").to_string();
                        let args = item
                            .pointer("/function/arguments")
                            .and_then(Value::as_str)
                            .and_then(|s| serde_json::from_str(s).ok())
                            .unwrap_or_else(|| json!({}));
                        Some(StreamToolCall { id, name, arguments: args })
                    })
                    .collect()
            })
            .unwrap_or_default();
        for tc in &tool_calls {
            let _ = emit(tx, StreamEvent::ToolCall {
                id: tc.id.clone(),
                name: tc.name.clone(),
                arguments: tc.arguments.clone(),
            }).await;
        }
        let usage = parse_openai_usage(val.get("usage"));
        if let Some(u) = &usage {
            let _ = emit(tx, StreamEvent::Usage { usage: u.clone() }).await;
        }
        let finish_reason = val
            .pointer("/choices/0/finish_reason")
            .and_then(Value::as_str)
            .unwrap_or(if tool_calls.is_empty() { "stop" } else { "tool_calls" })
            .to_string();
        let _ = emit(tx, StreamEvent::Done { finish_reason, text, reasoning, tool_calls, usage }).await;
        return Ok(());
    }

    let mut parser = SseLineParser::default();
    let mut full_text = String::new();
    let mut full_reasoning = String::new();
    let mut partial_calls: BTreeMap<usize, (String, String, String)> = BTreeMap::new();
    let mut usage: Option<StreamUsage> = None;
    let mut finish_reason = String::new();
    let mut emitted_any = false;

    while let Some(chunk) = resp.chunk().await.map_err(|e| StepError::transport(e, emitted_any))? {
        if cancel.load(Ordering::Relaxed) {
            return Err(StepError { status: None, code: "cancelled".into(), message: "已停止生成。".into(), emitted_any });
        }
        for (_event, data) in parser.push(&chunk) {
            let trimmed = data.trim();
            if trimmed.is_empty() || trimmed == "[DONE]" {
                continue;
            }
            let Ok(chunk) = serde_json::from_str::<OpenAiChatChunk<'_>>(trimmed) else {
                continue;
            };
            if let Some(u) = chunk.usage.as_ref().and_then(OpenAiUsageWire::to_stream_usage) {
                usage = Some(u.clone());
                let _ = emit(tx, StreamEvent::Usage { usage: u }).await;
            }
            if let Some(choice) = chunk.choices.as_ref().and_then(|choices| choices.first()) {
                if let Some(reason) = choice.finish_reason.as_deref() {
                    if !reason.is_empty() {
                        finish_reason = reason.to_string();
                    }
                }
                if let Some(delta) = choice.delta.as_ref() {
                    if let Some(r) = delta
                        .reasoning_content
                        .as_deref()
                        .or_else(|| delta.reasoning.as_deref())
                    {
                        if !r.is_empty() {
                            emitted_any = true;
                            full_reasoning.push_str(r);
                            let _ = emit(tx, StreamEvent::Reasoning { text: r.to_string() }).await;
                        }
                    }
                    if let Some(content) = delta.content.as_deref() {
                        if !content.is_empty() {
                            emitted_any = true;
                            full_text.push_str(content);
                            let _ = emit(tx, StreamEvent::Delta { text: content.to_string() }).await;
                        }
                    }
                    if let Some(calls) = delta.tool_calls.as_deref() {
                        for tc in calls {
                            let idx = tc.index.unwrap_or(0) as usize;
                            let entry = partial_calls
                                .entry(idx)
                                .or_insert_with(|| (format!("call_{idx}"), String::new(), String::new()));
                            if let Some(id) = tc.id.as_deref() {
                                if !id.is_empty() {
                                    entry.0 = id.to_string();
                                }
                            }
                            if let Some(function) = tc.function.as_ref() {
                                if let Some(name) = function.name.as_deref() {
                                    entry.1.push_str(name);
                                }
                                if let Some(args) = function.arguments.as_deref() {
                                    entry.2.push_str(args);
                                }
                            }
                            emitted_any = true;
                        }
                    }
                }
            }
        }
    }

    let tool_calls: Vec<StreamToolCall> = partial_calls
        .into_values()
        .filter(|(_, name, _)| !name.is_empty())
        .map(|(id, name, args_str)| {
            let arguments = serde_json::from_str::<Value>(&args_str).unwrap_or_else(|_| json!({}));
            StreamToolCall { id, name, arguments }
        })
        .collect();

    for tc in &tool_calls {
        let _ = emit(tx, StreamEvent::ToolCall {
            id: tc.id.clone(),
            name: tc.name.clone(),
            arguments: tc.arguments.clone(),
        }).await;
    }

    if finish_reason.is_empty() {
        finish_reason = if tool_calls.is_empty() { "stop".into() } else { "tool_calls".into() };
    }
    let _ = emit(tx, StreamEvent::Done {
        finish_reason,
        text: full_text,
        reasoning: (!full_reasoning.is_empty()).then_some(full_reasoning),
        tool_calls,
        usage,
    }).await;
    Ok(())
}

fn parse_openai_usage(value: Option<&Value>) -> Option<StreamUsage> {
    let u = value?.as_object()?;
    let input = u.get("prompt_tokens").or_else(|| u.get("input_tokens")).and_then(Value::as_u64).unwrap_or(0);
    let output = u.get("completion_tokens").or_else(|| u.get("output_tokens")).and_then(Value::as_u64).unwrap_or(0);
    let total = u.get("total_tokens").and_then(Value::as_u64).unwrap_or(input + output);
    if input == 0 && output == 0 && total == 0 {
        return None;
    }
    let cache_read = u
        .get("prompt_tokens_details")
        .or_else(|| u.get("input_tokens_details"))
        .and_then(|d| d.get("cached_tokens"))
        .and_then(Value::as_u64);
    Some(StreamUsage {
        input_tokens: input,
        output_tokens: output,
        total_tokens: total,
        cache_read_tokens: cache_read,
        cache_write_tokens: None,
    })
}

// ============================================================================
// 2. OpenAI Responses API Streaming
// ============================================================================

fn build_openai_responses_input(messages: &[ChatMessage]) -> Vec<Value> {
    let mut input = Vec::new();
    for msg in messages {
        match msg.role.as_str() {
            "user" => {
                if msg.images.is_empty() {
                    input.push(json_object([
                        ("role", Value::String("user".into())),
                        ("content", Value::String(msg.content.clone())),
                    ]));
                } else {
                    let mut parts = Vec::new();
                    if !msg.content.is_empty() {
                        parts.push(json_object([
                            ("type", Value::String("input_text".into())),
                            ("text", Value::String(msg.content.clone())),
                        ]));
                    }
                    for img in &msg.images {
                        parts.push(json_object([
                            ("type", Value::String("input_image".into())),
                            ("image_url", Value::String(img.as_data_url())),
                        ]));
                    }
                    input.push(json_object([
                        ("role", Value::String("user".into())),
                        ("content", Value::Array(parts)),
                    ]));
                }
            }
            "assistant" => {
                if !msg.content.is_empty() {
                    let content = vec![json_object([
                        ("type", Value::String("output_text".into())),
                        ("text", Value::String(msg.content.clone())),
                    ])];
                    input.push(json_object([
                        ("type", Value::String("message".into())),
                        ("role", Value::String("assistant".into())),
                        ("content", Value::Array(content)),
                    ]));
                }
                for tc in &msg.tool_calls {
                    input.push(json_object([
                        ("type", Value::String("function_call".into())),
                        ("call_id", Value::String(tc.id.clone())),
                        ("name", Value::String(tc.name.clone())),
                        ("arguments", Value::String(tc.arguments.to_string())),
                    ]));
                }
            }
            "tool" => {
                input.push(json_object([
                    ("type", Value::String("function_call_output".into())),
                    (
                        "call_id",
                        Value::String(msg.tool_call_id.clone().unwrap_or_else(|| "call".into())),
                    ),
                    ("output", Value::String(msg.content.clone())),
                ]));
                if !msg.images.is_empty() {
                    let mut parts = vec![json_object([
                        ("type", Value::String("input_text".into())),
                        (
                            "text",
                            Value::String(format!(
                                "[Tool {} visual screenshot attached]",
                                msg.tool_name.as_deref().unwrap_or("screenshot")
                            )),
                        ),
                    ])];
                    for img in &msg.images {
                        parts.push(json_object([
                            ("type", Value::String("input_image".into())),
                            ("image_url", Value::String(img.as_data_url())),
                        ]));
                    }
                    input.push(json_object([
                        ("role", Value::String("user".into())),
                        ("content", Value::Array(parts)),
                    ]));
                }
            }
            _ => {}
        }
    }
    input
}

#[derive(Deserialize)]
struct ResponsesItem<'a> {
    #[serde(default, rename = "type", borrow)]
    kind: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    id: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    call_id: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    name: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    arguments: Option<Cow<'a, str>>,
}

#[derive(Deserialize)]
struct ResponsesResponse<'a> {
    #[serde(default)]
    usage: Option<OpenAiUsageWire>,
    #[serde(default, borrow)]
    error: Option<&'a RawValue>,
}

#[derive(Deserialize)]
struct ResponsesChunk<'a> {
    #[serde(default, rename = "type", borrow)]
    kind: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    delta: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    item: Option<ResponsesItem<'a>>,
    #[serde(default, borrow)]
    item_id: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    arguments: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    response: Option<ResponsesResponse<'a>>,
    #[serde(default, borrow)]
    error: Option<&'a RawValue>,
}

#[allow(clippy::too_many_arguments)]
async fn stream_openai_responses(
    http: &reqwest::Client,
    provider: &Provider,
    model: &str,
    secret: &str,
    key_index: usize,
    request: &ChatStreamRequest,
    tools: &[ToolSpec],
    quirks: &ProviderQuirks,
    cancel: &AtomicBool,
    tx: &mpsc::Sender<StreamEvent>,
) -> Result<(), StepError> {
    let url = responses_url(provider.base_for_wire(Wire::OpenaiResponses), provider.full_url);
    let mut body = json_object([
        ("model", Value::String(model.to_string())),
        (
            "input",
            Value::Array(build_openai_responses_input(&request.messages)),
        ),
        ("stream", Value::Bool(true)),
    ]);
    if !request.system.trim().is_empty() {
        body["instructions"] = Value::String(request.system.clone());
    }
    if let Some(temp) = request.temperature {
        body["temperature"] = Value::from(temp);
    }
    if let Some(max_tokens) = request.max_tokens {
        body["max_output_tokens"] = Value::from(max_tokens);
    }
    if !tools.is_empty() {
        let tools = tools
            .iter()
            .map(|t| {
                json_object([
                    ("type", Value::String("function".into())),
                    ("name", Value::String(t.name.clone())),
                    ("description", Value::String(t.description.clone())),
                    ("parameters", t.input_schema.clone()),
                ])
            })
            .collect();
        body["tools"] = Value::Array(tools);
    }
    apply_quirks_to_body(&mut body, Wire::OpenaiResponses, quirks);

    let mut req = http.post(&url).json(&body);
    if !secret.is_empty() {
        req = req.bearer_auth(secret);
    }
    req = attach_custom_headers(req, &provider.headers);

    let mut resp = req.send().await.map_err(|e| StepError::transport(e, false))?;
    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let text = resp.text().await.unwrap_or_default();
        let (code, message) = format_http_error(status, &extract_upstream_error_detail(&text));
        return Err(StepError { status: Some(status), code, message, emitted_any: false });
    }

    let _ = emit(tx, StreamEvent::Meta {
        provider: provider.name.clone(),
        model: model.to_string(),
        wire: Wire::OpenaiResponses,
        key_index,
        fallback_from: None,
        redacted_count: 0,
    }).await;

    let mut parser = SseLineParser::default();
    let mut full_text = String::new();
    let mut full_reasoning = String::new();
    let mut calls_by_item: BTreeMap<String, (String, String, String)> = BTreeMap::new();
    let mut usage: Option<StreamUsage> = None;
    let mut emitted_any = false;

    while let Some(chunk) = resp.chunk().await.map_err(|e| StepError::transport(e, emitted_any))? {
        if cancel.load(Ordering::Relaxed) {
            return Err(StepError { status: None, code: "cancelled".into(), message: "已停止生成。".into(), emitted_any });
        }
        for (event_name, data) in parser.push(&chunk) {
            let trimmed = data.trim();
            if trimmed.is_empty() || trimmed == "[DONE]" {
                continue;
            }
            let Ok(chunk) = serde_json::from_str::<ResponsesChunk<'_>>(trimmed) else {
                continue;
            };
            let kind = chunk.kind.as_deref().unwrap_or(event_name.as_str());
            match kind {
                "response.output_text.delta" => {
                    if let Some(delta) = chunk.delta.as_deref() {
                        if !delta.is_empty() {
                            emitted_any = true;
                            full_text.push_str(delta);
                            let _ = emit(tx, StreamEvent::Delta { text: delta.to_string() }).await;
                        }
                    }
                }
                "response.reasoning_summary_text.delta" | "response.reasoning_text.delta" => {
                    if let Some(delta) = chunk.delta.as_deref() {
                        if !delta.is_empty() {
                            emitted_any = true;
                            full_reasoning.push_str(delta);
                            let _ = emit(tx, StreamEvent::Reasoning { text: delta.to_string() }).await;
                        }
                    }
                }
                "response.output_item.added" => {
                    if let Some(item) = chunk.item.as_ref() {
                        if item.kind.as_deref() == Some("function_call") {
                            let item_id = item.id.as_deref().unwrap_or("fc").to_string();
                            let call_id = item.call_id.as_deref().unwrap_or(&item_id).to_string();
                            let name = item.name.as_deref().unwrap_or("").to_string();
                            let args = item.arguments.as_deref().unwrap_or("").to_string();
                            calls_by_item.insert(item_id, (call_id, name, args));
                            emitted_any = true;
                        }
                    }
                }
                "response.function_call_arguments.delta" => {
                    if let Some(item_id) = chunk.item_id.as_deref() {
                        if let Some(delta) = chunk.delta.as_deref() {
                            let entry = calls_by_item
                                .entry(item_id.to_string())
                                .or_insert_with(|| (item_id.to_string(), String::new(), String::new()));
                            entry.2.push_str(delta);
                            emitted_any = true;
                        }
                    }
                }
                "response.function_call_arguments.done" => {
                    if let Some(item_id) = chunk.item_id.as_deref() {
                        if let Some(args) = chunk.arguments.as_deref() {
                            if let Some(entry) = calls_by_item.get_mut(item_id) {
                                entry.2 = args.to_string();
                            }
                        }
                    }
                }
                "response.completed" => {
                    if let Some(u) = chunk
                        .response
                        .as_ref()
                        .and_then(|response| response.usage.as_ref())
                        .and_then(OpenAiUsageWire::to_stream_usage)
                    {
                        usage = Some(u.clone());
                        let _ = emit(tx, StreamEvent::Usage { usage: u }).await;
                    }
                }
                "error" | "response.failed" => {
                    let msg = chunk
                        .error
                        .as_ref()
                        .and_then(|raw| raw_error_message(raw))
                        .or_else(|| {
                            chunk
                                .response
                                .as_ref()
                                .and_then(|response| response.error.as_ref())
                                .and_then(|raw| raw_error_message(raw))
                        })
                        .unwrap_or_else(|| "Responses 流返回错误".to_string());
                    return Err(StepError { status: None, code: "upstream_error".into(), message: msg, emitted_any });
                }
                _ => {}
            }
        }
    }

    let tool_calls: Vec<StreamToolCall> = calls_by_item
        .into_values()
        .filter(|(_, name, _)| !name.is_empty())
        .map(|(id, name, args_str)| StreamToolCall {
            id,
            name,
            arguments: serde_json::from_str(&args_str).unwrap_or_else(|_| json!({})),
        })
        .collect();

    for tc in &tool_calls {
        let _ = emit(tx, StreamEvent::ToolCall {
            id: tc.id.clone(),
            name: tc.name.clone(),
            arguments: tc.arguments.clone(),
        }).await;
    }

    let finish_reason = if tool_calls.is_empty() { "stop".into() } else { "tool_calls".into() };
    let _ = emit(tx, StreamEvent::Done {
        finish_reason,
        text: full_text,
        reasoning: (!full_reasoning.is_empty()).then_some(full_reasoning),
        tool_calls,
        usage,
    }).await;
    Ok(())
}

// ============================================================================
// 3. Anthropic Messages API Streaming
// ============================================================================

fn build_anthropic_messages(messages: &[ChatMessage]) -> Vec<Value> {
    let mut out: Vec<Value> = Vec::new();
    let push_blocks = |out: &mut Vec<Value>, role: &str, mut blocks: Vec<Value>| {
        if blocks.is_empty() {
            return;
        }
        if let Some(last) = out.last_mut() {
            if last.get("role").and_then(Value::as_str) == Some(role) {
                if let Some(arr) = last.get_mut("content").and_then(Value::as_array_mut) {
                    arr.append(&mut blocks);
                    return;
                }
            }
        }
        out.push(json_object([
            ("role", Value::String(role.to_string())),
            ("content", Value::Array(blocks)),
        ]));
    };

    for msg in messages {
        match msg.role.as_str() {
            "user" => {
                let mut blocks = Vec::new();
                for img in &msg.images {
                    let (mime, b64) = img.clean_base64();
                    let source = json_object([
                        ("type", Value::String("base64".into())),
                        ("media_type", Value::String(mime.to_string())),
                        ("data", Value::String(b64.to_string())),
                    ]);
                    blocks.push(json_object([
                        ("type", Value::String("image".into())),
                        ("source", source),
                    ]));
                }
                if !msg.content.is_empty() || blocks.is_empty() {
                    blocks.push(json_object([
                        ("type", Value::String("text".into())),
                        ("text", Value::String(msg.content.clone())),
                    ]));
                }
                push_blocks(&mut out, "user", blocks);
            }
            "assistant" => {
                let mut blocks = Vec::new();
                if !msg.content.is_empty() {
                    blocks.push(json_object([
                        ("type", Value::String("text".into())),
                        ("text", Value::String(msg.content.clone())),
                    ]));
                }
                for tc in &msg.tool_calls {
                    blocks.push(json_object([
                        ("type", Value::String("tool_use".into())),
                        ("id", Value::String(tc.id.clone())),
                        ("name", Value::String(tc.name.clone())),
                        ("input", tc.arguments.clone()),
                    ]));
                }
                push_blocks(&mut out, "assistant", blocks);
            }
            "tool" => {
                let content_val = if msg.images.is_empty() {
                    Value::String(msg.content.clone())
                } else {
                    let mut parts = vec![json_object([
                        ("type", Value::String("text".into())),
                        ("text", Value::String(msg.content.clone())),
                    ])];
                    for img in &msg.images {
                        let (mime, b64) = img.clean_base64();
                        let source = json_object([
                            ("type", Value::String("base64".into())),
                            ("media_type", Value::String(mime.to_string())),
                            ("data", Value::String(b64.to_string())),
                        ]);
                        parts.push(json_object([
                            ("type", Value::String("image".into())),
                            ("source", source),
                        ]));
                    }
                    Value::Array(parts)
                };
                push_blocks(
                    &mut out,
                    "user",
                    vec![json_object([
                        ("type", Value::String("tool_result".into())),
                        (
                            "tool_use_id",
                            Value::String(msg.tool_call_id.clone().unwrap_or_else(|| "tool".into())),
                        ),
                        ("content", content_val),
                    ])],
                );
            }
            _ => {}
        }
    }
    out
}

#[derive(Deserialize, Default)]
struct AnthropicUsageWire {
    #[serde(default)]
    input_tokens: Option<u64>,
    #[serde(default)]
    output_tokens: Option<u64>,
    #[serde(default)]
    cache_read_input_tokens: Option<u64>,
    #[serde(default)]
    cache_creation_input_tokens: Option<u64>,
}

#[derive(Deserialize)]
struct AnthropicMessageWire {
    #[serde(default)]
    usage: Option<AnthropicUsageWire>,
}

#[derive(Deserialize)]
struct AnthropicContentBlockWire<'a> {
    #[serde(default, rename = "type", borrow)]
    kind: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    id: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    name: Option<Cow<'a, str>>,
}

#[derive(Deserialize)]
struct AnthropicDeltaWire<'a> {
    #[serde(default, rename = "type", borrow)]
    kind: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    text: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    thinking: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    partial_json: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    stop_reason: Option<Cow<'a, str>>,
}

#[derive(Deserialize)]
struct AnthropicChunk<'a> {
    #[serde(default, rename = "type", borrow)]
    kind: Option<Cow<'a, str>>,
    #[serde(default)]
    index: Option<u64>,
    #[serde(default)]
    message: Option<AnthropicMessageWire>,
    #[serde(default, borrow)]
    content_block: Option<AnthropicContentBlockWire<'a>>,
    #[serde(default, borrow)]
    delta: Option<AnthropicDeltaWire<'a>>,
    #[serde(default)]
    usage: Option<AnthropicUsageWire>,
    #[serde(default, borrow)]
    error: Option<&'a RawValue>,
}

#[allow(clippy::too_many_arguments)]
async fn stream_anthropic(
    http: &reqwest::Client,
    provider: &Provider,
    model: &str,
    secret: &str,
    key_index: usize,
    request: &ChatStreamRequest,
    tools: &[ToolSpec],
    quirks: &ProviderQuirks,
    cancel: &AtomicBool,
    tx: &mpsc::Sender<StreamEvent>,
) -> Result<(), StepError> {
    let url = anthropic_url_opts(provider.base_for_wire(Wire::Anthropic), provider.full_url);
    let max_tokens = request.max_tokens.unwrap_or(4096);
    let mut body = json_object([
        ("model", Value::String(model.to_string())),
        ("max_tokens", Value::from(max_tokens)),
        (
            "messages",
            Value::Array(build_anthropic_messages(&request.messages)),
        ),
        ("stream", Value::Bool(true)),
    ]);
    if !request.system.trim().is_empty() {
        body["system"] = Value::String(request.system.clone());
    }
    if let Some(temp) = request.temperature {
        body["temperature"] = Value::from(temp);
    }
    if !tools.is_empty() {
        let tools = tools
            .iter()
            .map(|t| {
                json_object([
                    ("name", Value::String(t.name.clone())),
                    ("description", Value::String(t.description.clone())),
                    ("input_schema", t.input_schema.clone()),
                ])
            })
            .collect();
        body["tools"] = Value::Array(tools);
    }
    apply_quirks_to_body(&mut body, Wire::Anthropic, quirks);

    let mut req = http
        .post(&url)
        .header("anthropic-version", "2023-06-01")
        .json(&body);
    if !secret.is_empty() {
        req = req.header("x-api-key", secret);
    }
    req = attach_custom_headers(req, &provider.headers);

    let mut resp = req.send().await.map_err(|e| StepError::transport(e, false))?;
    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let text = resp.text().await.unwrap_or_default();
        let (code, message) = format_http_error(status, &extract_upstream_error_detail(&text));
        return Err(StepError { status: Some(status), code, message, emitted_any: false });
    }

    let _ = emit(tx, StreamEvent::Meta {
        provider: provider.name.clone(),
        model: model.to_string(),
        wire: Wire::Anthropic,
        key_index,
        fallback_from: None,
        redacted_count: 0,
    }).await;

    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_ascii_lowercase();

    if content_type.contains("application/json") && !content_type.contains("event-stream") {
        let val: Value = resp.json().await.map_err(|_| StepError {
            status: None,
            code: "invalid_response".into(),
            message: "Anthropic 响应不是合法 JSON。".into(),
            emitted_any: false,
        })?;
        let mut text = String::new();
        let mut reasoning = String::new();
        let mut tool_calls = Vec::new();
        for block in val.get("content").and_then(Value::as_array).into_iter().flatten() {
            match block.get("type").and_then(Value::as_str).unwrap_or("") {
                "text" => {
                    if let Some(t) = block.get("text").and_then(Value::as_str) {
                        text.push_str(t);
                    }
                }
                "thinking" => {
                    if let Some(t) = block.get("thinking").and_then(Value::as_str) {
                        reasoning.push_str(t);
                    }
                }
                "tool_use" => {
                    let id = block.get("id").and_then(Value::as_str).unwrap_or("toolu").to_string();
                    let name = block.get("name").and_then(Value::as_str).unwrap_or("").to_string();
                    let arguments = block.get("input").cloned().unwrap_or_else(|| json!({}));
                    if !name.is_empty() {
                        tool_calls.push(StreamToolCall { id, name, arguments });
                    }
                }
                _ => {}
            }
        }
        if !reasoning.is_empty() {
            let _ = emit(tx, StreamEvent::Reasoning { text: reasoning.clone() }).await;
        }
        if !text.is_empty() {
            let _ = emit(tx, StreamEvent::Delta { text: text.clone() }).await;
        }
        for tc in &tool_calls {
            let _ = emit(tx, StreamEvent::ToolCall { id: tc.id.clone(), name: tc.name.clone(), arguments: tc.arguments.clone() }).await;
        }
        let finish_reason = val.get("stop_reason").and_then(Value::as_str).unwrap_or("end_turn").to_string();
        let _ = emit(tx, StreamEvent::Done {
            finish_reason,
            text,
            reasoning: (!reasoning.is_empty()).then_some(reasoning),
            tool_calls,
            usage: None,
        }).await;
        return Ok(());
    }

    let mut parser = SseLineParser::default();
    let mut full_text = String::new();
    let mut full_reasoning = String::new();
    let mut blocks: BTreeMap<usize, (String, String, String)> = BTreeMap::new();
    let mut usage = StreamUsage::default();
    let mut has_usage = false;
    let mut finish_reason = String::new();
    let mut emitted_any = false;

    while let Some(chunk) = resp.chunk().await.map_err(|e| StepError::transport(e, emitted_any))? {
        if cancel.load(Ordering::Relaxed) {
            return Err(StepError { status: None, code: "cancelled".into(), message: "已停止生成。".into(), emitted_any });
        }
        for (event_name, data) in parser.push(&chunk) {
            let trimmed = data.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(chunk) = serde_json::from_str::<AnthropicChunk<'_>>(trimmed) else {
                continue;
            };
            let kind = chunk.kind.as_deref().unwrap_or(event_name.as_str());
            match kind {
                "message_start" => {
                    if let Some(u) = chunk.message.as_ref().and_then(|message| message.usage.as_ref()) {
                        usage.input_tokens = u.input_tokens.unwrap_or(0);
                        usage.cache_read_tokens = u.cache_read_input_tokens;
                        usage.cache_write_tokens = u.cache_creation_input_tokens;
                        usage.total_tokens = usage.input_tokens + usage.output_tokens;
                        has_usage = true;
                    }
                }
                "content_block_start" => {
                    let idx = chunk.index.unwrap_or(0) as usize;
                    if let Some(cb) = chunk.content_block.as_ref() {
                        if cb.kind.as_deref() == Some("tool_use") {
                            let id = cb.id.as_deref().unwrap_or("toolu").to_string();
                            let name = cb.name.as_deref().unwrap_or("").to_string();
                            blocks.insert(idx, (id, name, String::new()));
                            emitted_any = true;
                        }
                    }
                }
                "content_block_delta" => {
                    let idx = chunk.index.unwrap_or(0) as usize;
                    if let Some(delta) = chunk.delta.as_ref() {
                        match delta.kind.as_deref().unwrap_or("") {
                            "text_delta" => {
                                if let Some(text) = delta.text.as_deref() {
                                    if !text.is_empty() {
                                        emitted_any = true;
                                        full_text.push_str(text);
                                        let _ = emit(tx, StreamEvent::Delta { text: text.to_string() }).await;
                                    }
                                }
                            }
                            "thinking_delta" => {
                                if let Some(text) = delta.thinking.as_deref() {
                                    if !text.is_empty() {
                                        emitted_any = true;
                                        full_reasoning.push_str(text);
                                        let _ = emit(tx, StreamEvent::Reasoning { text: text.to_string() }).await;
                                    }
                                }
                            }
                            "input_json_delta" => {
                                if let Some(part) = delta.partial_json.as_deref() {
                                    if let Some(entry) = blocks.get_mut(&idx) {
                                        entry.2.push_str(part);
                                    }
                                    emitted_any = true;
                                }
                            }
                            _ => {}
                        }
                    }
                }
                "message_delta" => {
                    if let Some(reason) = chunk
                        .delta
                        .as_ref()
                        .and_then(|delta| delta.stop_reason.as_deref())
                    {
                        finish_reason = reason.to_string();
                    }
                    if let Some(out) = chunk.usage.as_ref().and_then(|usage| usage.output_tokens) {
                        usage.output_tokens = out;
                        usage.total_tokens = usage.input_tokens + usage.output_tokens;
                        has_usage = true;
                    }
                }
                "error" => {
                    let msg = chunk
                        .error
                        .as_ref()
                        .and_then(|raw| raw_error_message(raw))
                        .unwrap_or_else(|| "Anthropic 流返回错误".to_string());
                    return Err(StepError { status: None, code: "upstream_error".into(), message: msg, emitted_any });
                }
                _ => {}
            }
        }
    }

    let tool_calls: Vec<StreamToolCall> = blocks
        .into_values()
        .filter(|(_, name, _)| !name.is_empty())
        .map(|(id, name, raw)| StreamToolCall {
            id,
            name,
            arguments: if raw.trim().is_empty() { json!({}) } else { serde_json::from_str(&raw).unwrap_or_else(|_| json!({})) },
        })
        .collect();

    for tc in &tool_calls {
        let _ = emit(tx, StreamEvent::ToolCall {
            id: tc.id.clone(),
            name: tc.name.clone(),
            arguments: tc.arguments.clone(),
        }).await;
    }

    let final_usage = has_usage.then_some(usage);
    if let Some(u) = &final_usage {
        let _ = emit(tx, StreamEvent::Usage { usage: u.clone() }).await;
    }
    if finish_reason.is_empty() {
        finish_reason = if tool_calls.is_empty() { "end_turn".into() } else { "tool_use".into() };
    }
    let _ = emit(tx, StreamEvent::Done {
        finish_reason,
        text: full_text,
        reasoning: (!full_reasoning.is_empty()).then_some(full_reasoning),
        tool_calls,
        usage: final_usage,
    }).await;
    Ok(())
}

// ============================================================================
// 4. Google Gemini Native SSE Streaming
// ============================================================================

fn build_gemini_contents(messages: &[ChatMessage]) -> Vec<Value> {
    let mut contents = Vec::new();
    for msg in messages {
        match msg.role.as_str() {
            "user" => {
                let mut parts = Vec::new();
                if !msg.content.is_empty() {
                    parts.push(json_object([("text", Value::String(msg.content.clone()))]));
                }
                for img in &msg.images {
                    let (mime, b64) = img.clean_base64();
                    parts.push(gemini_image_part(mime, b64));
                }
                if !parts.is_empty() {
                    contents.push(json_object([
                        ("role", Value::String("user".into())),
                        ("parts", Value::Array(parts)),
                    ]));
                }
            }
            "assistant" => {
                let mut parts = Vec::new();
                if !msg.content.is_empty() {
                    parts.push(json_object([("text", Value::String(msg.content.clone()))]));
                }
                for tc in &msg.tool_calls {
                    parts.push(json_object([(
                        "functionCall",
                        json_object([
                            ("name", Value::String(tc.name.clone())),
                            ("args", tc.arguments.clone()),
                        ]),
                    )]));
                }
                if !parts.is_empty() {
                    contents.push(json_object([
                        ("role", Value::String("model".into())),
                        ("parts", Value::Array(parts)),
                    ]));
                }
            }
            "tool" => {
                let response_obj = serde_json::from_str::<Value>(&msg.content)
                    .ok()
                    .filter(|v| v.is_object())
                    .unwrap_or_else(|| {
                        json_object([("output", Value::String(msg.content.clone()))])
                    });
                let mut parts = vec![json_object([(
                    "functionResponse",
                    json_object([
                        (
                            "name",
                            Value::String(msg.tool_name.clone().unwrap_or_else(|| "tool".into())),
                        ),
                        ("response", response_obj),
                    ]),
                )])];
                for img in &msg.images {
                    let (mime, b64) = img.clean_base64();
                    parts.push(gemini_image_part(mime, b64));
                }
                contents.push(json_object([
                    ("role", Value::String("user".into())),
                    ("parts", Value::Array(parts)),
                ]));
            }
            _ => {}
        }
    }
    contents
}

fn gemini_image_part(mime: &str, b64: &str) -> Value {
    json_object([(
        "inlineData",
        json_object([
            ("mimeType", Value::String(mime.to_string())),
            ("data", Value::String(b64.to_string())),
        ]),
    )])
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GeminiUsageWire {
    #[serde(default)]
    prompt_token_count: Option<u64>,
    #[serde(default)]
    candidates_token_count: Option<u64>,
    #[serde(default)]
    total_token_count: Option<u64>,
    #[serde(default)]
    cached_content_token_count: Option<u64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GeminiFunctionCallWire<'a> {
    #[serde(default, borrow)]
    name: Option<Cow<'a, str>>,
    #[serde(default, borrow)]
    args: Option<&'a RawValue>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GeminiPartWire<'a> {
    #[serde(default, borrow)]
    text: Option<Cow<'a, str>>,
    #[serde(default)]
    thought: Option<bool>,
    #[serde(default, borrow)]
    function_call: Option<GeminiFunctionCallWire<'a>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GeminiContentWire<'a> {
    #[serde(default, borrow)]
    parts: Option<Vec<GeminiPartWire<'a>>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GeminiCandidateWire<'a> {
    #[serde(default, borrow)]
    content: Option<GeminiContentWire<'a>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GeminiChunk<'a> {
    #[serde(default)]
    usage_metadata: Option<GeminiUsageWire>,
    #[serde(default, borrow)]
    candidates: Option<Vec<GeminiCandidateWire<'a>>>,
}

#[allow(clippy::too_many_arguments)]
async fn stream_gemini(
    http: &reqwest::Client,
    provider: &Provider,
    model: &str,
    secret: &str,
    key_index: usize,
    request: &ChatStreamRequest,
    tools: &[ToolSpec],
    quirks: &ProviderQuirks,
    cancel: &AtomicBool,
    tx: &mpsc::Sender<StreamEvent>,
) -> Result<(), StepError> {
    let url = gemini_url(provider.base_for_wire(Wire::Gemini), model, true, provider.full_url);
    let mut body = json_object([(
        "contents",
        Value::Array(build_gemini_contents(&request.messages)),
    )]);
    if !request.system.trim().is_empty() {
        body["systemInstruction"] = json_object([(
            "parts",
            Value::Array(vec![json_object([(
                "text",
                Value::String(request.system.clone()),
            )])]),
        )]);
    }
    let mut gen_cfg = serde_json::Map::new();
    if let Some(temp) = request.temperature {
        gen_cfg.insert("temperature".into(), Value::from(temp));
    }
    if let Some(max_tokens) = request.max_tokens {
        gen_cfg.insert("maxOutputTokens".into(), Value::from(max_tokens));
    }
    if !gen_cfg.is_empty() {
        body["generationConfig"] = Value::Object(gen_cfg);
    }
    if !tools.is_empty() {
        let declarations = tools
            .iter()
            .map(|t| {
                json_object([
                    ("name", Value::String(t.name.clone())),
                    ("description", Value::String(t.description.clone())),
                    ("parameters", sanitize_gemini_schema(&t.input_schema)),
                ])
            })
            .collect();
        body["tools"] = Value::Array(vec![json_object([(
            "functionDeclarations",
            Value::Array(declarations),
        )])]);
    }
    apply_quirks_to_body(&mut body, Wire::Gemini, quirks);

    let mut req = http.post(&url).json(&body);
    if !secret.is_empty() {
        req = req.header("x-goog-api-key", secret);
    }
    req = attach_custom_headers(req, &provider.headers);

    let mut resp = req.send().await.map_err(|e| StepError::transport(e, false))?;
    if !resp.status().is_success() {
        let status = resp.status().as_u16();
        let text = resp.text().await.unwrap_or_default();
        let (code, message) = format_http_error(status, &extract_upstream_error_detail(&text));
        return Err(StepError { status: Some(status), code, message, emitted_any: false });
    }

    let _ = emit(tx, StreamEvent::Meta {
        provider: provider.name.clone(),
        model: model.to_string(),
        wire: Wire::Gemini,
        key_index,
        fallback_from: None,
        redacted_count: 0,
    }).await;

    let mut parser = SseLineParser::default();
    let mut full_text = String::new();
    let mut full_reasoning = String::new();
    let mut tool_calls = Vec::new();
    let mut usage: Option<StreamUsage> = None;
    let mut emitted_any = false;

    while let Some(chunk) = resp.chunk().await.map_err(|e| StepError::transport(e, emitted_any))? {
        if cancel.load(Ordering::Relaxed) {
            return Err(StepError { status: None, code: "cancelled".into(), message: "已停止生成。".into(), emitted_any });
        }
        for (_event, data) in parser.push(&chunk) {
            let trimmed = data.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(chunk) = serde_json::from_str::<GeminiChunk<'_>>(trimmed) else {
                continue;
            };
            if let Some(meta) = chunk.usage_metadata.as_ref() {
                let input = meta.prompt_token_count.unwrap_or(0);
                let output = meta.candidates_token_count.unwrap_or(0);
                let total = meta.total_token_count.unwrap_or(input + output);
                let cached = meta.cached_content_token_count;
                let u = StreamUsage { input_tokens: input, output_tokens: output, total_tokens: total, cache_read_tokens: cached, cache_write_tokens: None };
                usage = Some(u.clone());
                let _ = emit(tx, StreamEvent::Usage { usage: u }).await;
            }
            if let Some(parts) = chunk
                .candidates
                .as_ref()
                .and_then(|candidates| candidates.first())
                .and_then(|candidate| candidate.content.as_ref())
                .and_then(|content| content.parts.as_ref())
            {
                for part in parts {
                    if let Some(text) = part.text.as_deref() {
                        if !text.is_empty() {
                            emitted_any = true;
                            if part.thought == Some(true) {
                                full_reasoning.push_str(text);
                                let _ = emit(tx, StreamEvent::Reasoning { text: text.to_string() }).await;
                            } else {
                                full_text.push_str(text);
                                let _ = emit(tx, StreamEvent::Delta { text: text.to_string() }).await;
                            }
                        }
                    }
                    if let Some(fc) = part.function_call.as_ref() {
                        if let Some(name) = fc.name.as_deref() {
                            emitted_any = true;
                            let id = format!("gem_{}", tool_calls.len() + 1);
                            let name = name.to_string();
                            let arguments = fc
                                .args
                                .as_ref()
                                .and_then(|raw| serde_json::from_str::<Value>(raw.get()).ok())
                                .unwrap_or_else(|| json!({}));
                            let _ = emit(tx, StreamEvent::ToolCall {
                                id: id.clone(),
                                name: name.clone(),
                                arguments: arguments.clone(),
                            }).await;
                            tool_calls.push(StreamToolCall { id, name, arguments });
                        }
                    }
                }
            }
        }
    }

    let finish_reason = if tool_calls.is_empty() { "stop".into() } else { "tool_calls".into() };
    let _ = emit(tx, StreamEvent::Done {
        finish_reason,
        text: full_text,
        reasoning: (!full_reasoning.is_empty()).then_some(full_reasoning),
        tool_calls,
        usage,
    }).await;
    Ok(())
}

/// Strips JSON Schema keywords rejected by Gemini function declarations (`additionalProperties`, `$schema`).
fn sanitize_gemini_schema(schema: &Value) -> Value {
    match schema {
        Value::Object(map) => {
            let mut next = serde_json::Map::new();
            for (k, v) in map {
                if matches!(k.as_str(), "additionalProperties" | "$schema" | "default" | "examples") {
                    continue;
                }
                next.insert(k.clone(), sanitize_gemini_schema(v));
            }
            Value::Object(next)
        }
        Value::Array(arr) => Value::Array(arr.iter().map(sanitize_gemini_schema).collect()),
        other => other.clone(),
    }
}

// ============================================================================
// Incremental UTF-8 SSE Parser
// ============================================================================

#[derive(Default)]
struct SseLineParser {
    bytes: Vec<u8>,
    /// Offset up to which `bytes` has no line terminator left; keeps the scan
    /// linear instead of rescanning buffered bytes on every chunk.
    scanned: usize,
    event_name: String,
    data_lines: Vec<String>,
}

impl SseLineParser {
    fn push(&mut self, chunk: &[u8]) -> Vec<(String, String)> {
        self.bytes.extend_from_slice(chunk);
        let mut events = Vec::new();
        // Consume complete lines as borrowed slices and drop them in one pass;
        // draining per line would move the whole buffer for every event.
        let mut line_start = 0;
        while let Some(pos) = self.bytes[self.scanned..].iter().position(|&b| b == b'\n')
        {
            let end = self.scanned + pos;
            let mut line_bytes = &self.bytes[line_start..end];
            if line_bytes.ends_with(b"\r") {
                line_bytes = &line_bytes[..line_bytes.len() - 1];
            }
            let line = String::from_utf8_lossy(line_bytes);
            if line.is_empty() {
                if !self.data_lines.is_empty() {
                    let ev = std::mem::take(&mut self.event_name);
                    let data = if self.data_lines.len() == 1 {
                        self.data_lines.pop().unwrap()
                    } else {
                        let joined = self.data_lines.join("\n");
                        self.data_lines.clear();
                        joined
                    };
                    events.push((ev, data));
                } else {
                    self.event_name.clear();
                }
            } else if let Some(rest) = line.strip_prefix("event:") {
                self.event_name = rest.trim().to_string();
            } else if let Some(rest) = line.strip_prefix("data:") {
                let value = rest.strip_prefix(' ').unwrap_or(rest);
                self.data_lines.push(value.to_string());
            }
            line_start = end + 1;
            self.scanned = line_start;
        }
        if line_start > 0 {
            self.bytes.drain(..line_start);
        }
        self.scanned = self.bytes.len();
        events
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{routing::post, Router};
    use std::sync::atomic::AtomicUsize;

    #[test]
    fn sse_parser_handles_fragmented_utf8_and_multiline_events() {
        let mut parser = SseLineParser::default();
        let raw = "event: delta\ndata: {\"text\":\"你好\"}\n\ndata: {\"text\":\"世界\"}\n\n".as_bytes();
        let mut out = Vec::new();
        for chunk in raw.chunks(5) {
            out.extend(parser.push(chunk));
        }
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].0, "delta");
        assert!(out[0].1.contains("你好"));
        assert!(out[1].1.contains("世界"));
    }

    #[test]
    fn sse_parser_chunk_boundaries_keep_line_and_event_semantics() {
        let raw = concat!(
            "event: delta\r\n",
            "data: {\"text\":\"你好🙂\"}\r\n",
            "\r\n",
            "data: first half\n",
            "data: second half\n",
            "\n",
            ": comment line\n",
            "event: done\n",
            "data: [DONE]\n",
            "\n"
        );
        let reference = vec![
            ("delta".to_string(), "{\"text\":\"你好🙂\"}".to_string()),
            (String::new(), "first half\nsecond half".to_string()),
            ("done".to_string(), "[DONE]".to_string()),
        ];
        let mut whole = SseLineParser::default();
        assert_eq!(whole.push(raw.as_bytes()), reference);
        // Every split point must produce the same events, including splits that
        // land inside a CRLF pair or inside a multi-byte character.
        for size in 1..=raw.len() {
            let mut parser = SseLineParser::default();
            let mut out = Vec::new();
            for chunk in raw.as_bytes().chunks(size) {
                out.extend(parser.push(chunk));
            }
            assert_eq!(out, reference, "chunk size {size}");
        }
    }

    #[test]
    fn sse_parser_keeps_partial_lines_across_many_chunks() {
        let mut parser = SseLineParser::default();
        let mut raw = String::new();
        for i in 0..2000 {
            raw.push_str(&format!("data: line-{i}\n"));
        }
        raw.push_str("\n");
        let mut out = Vec::new();
        assert!(parser.push(&raw.as_bytes()[..4]).is_empty());
        assert_eq!(parser.scanned, 4, "the unfinished prefix has already been scanned");
        raw.drain(..4);
        // Feed a partial line first, then the remainder in small chunks; the
        // parser must not rescan or lose buffered bytes between pushes.
        for chunk in raw.as_bytes().chunks(97) {
            out.extend(parser.push(chunk));
        }
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].1.lines().count(), 2000);
        assert_eq!(out[0].1.lines().next(), Some("line-0"));
        assert_eq!(out[0].1.lines().last(), Some("line-1999"));
        assert!(parser.bytes.is_empty());
        assert_eq!(parser.scanned, 0);
    }

    #[tokio::test]
    async fn openai_chat_stream_assembles_reasoning_text_tool_calls_and_fails_over_keys() {
        let attempts = Arc::new(AtomicUsize::new(0));
        let seen = attempts.clone();
        let app = Router::new().route(
            "/v1/chat/completions",
            post(move |headers: axum::http::HeaderMap| {
                let seen = seen.clone();
                async move {
                    seen.fetch_add(1, Ordering::SeqCst);
                    let auth = headers
                        .get(axum::http::header::AUTHORIZATION)
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("");
                    if auth == "Bearer bad-key" {
                        return (
                            axum::http::StatusCode::UNAUTHORIZED,
                            [(axum::http::header::CONTENT_TYPE, "application/json")],
                            r#"{"error":{"message":"invalid key"}}"#.to_string(),
                        );
                    }
                    let sse = concat!(
                        "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"先检查选中图层。\"},\"finish_reason\":null}]}\n\n",
                        "data: {\"choices\":[{\"delta\":{\"content\":\"我先读取\"},\"finish_reason\":null}]}\n\n",
                        "data: {\"choices\":[{\"delta\":{\"content\":\"当前选择。\"},\"finish_reason\":null}]}\n\n",
                        "data: {\"choices\":[{\"delta\":{\"tool_calls\":[{\"index\":0,\"id\":\"call_1\",\"type\":\"function\",\"function\":{\"name\":\"get_selection\",\"arguments\":\"{}\"}}]},\"finish_reason\":\"tool_calls\"}]}\n\n",
                        "data: {\"usage\":{\"prompt_tokens\":120,\"completion_tokens\":35,\"total_tokens\":155}}\n\n",
                        "data: [DONE]\n\n"
                    );
                    (
                        axum::http::StatusCode::OK,
                        [(axum::http::header::CONTENT_TYPE, "text/event-stream")],
                        sse.to_string(),
                    )
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        let provider = Provider {
            id: "multi".into(),
            name: "MultiKey".into(),
            kind: ProviderKind::Api,
            base_url: format!("http://{addr}/v1"),
            secret: "bad-key".into(),
            secrets: vec!["bad-key".into(), "good-key".into()],
            model: "deepseek-v4-pro".into(),
            wire: Wire::OpenaiChat,
            ..Provider::default()
        };
        let req = ChatStreamRequest {
            session_id: "s1".into(),
            provider_id: None,
            model: None,
            system: "design helper".into(),
            messages: vec![ChatMessage {
                role: "user".into(),
                content: "看看选中了什么".into(),
                reasoning: None,
                images: vec![],
                tool_calls: vec![],
                tool_call_id: None,
                tool_name: None,
            }],
            tools: vec![ToolSpec {
                name: "get_selection".into(),
                description: "Read current selection".into(),
                input_schema: json!({ "type": "object", "properties": {} }),
            }],
            temperature: Some(0.3),
            max_tokens: Some(512),
            thinking: Some(true),
        };

        let core = crate::AgentCore::from_providers(crate::providers::ProviderSet {
            items: vec![provider],
            active: "multi".into(),
        });
        let auth_token = core.auth_token().to_string();
        let agent_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let agent_addr = agent_listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(agent_listener, core.router()).await.unwrap() });

        let resp = reqwest::Client::new()
            .post(format!("http://{agent_addr}/v1/chat/stream"))
            .bearer_auth(&auth_token)
            .json(&json!({
                "sessionId": req.session_id,
                "system": req.system,
                "messages": req.messages,
                "tools": req.tools,
                "temperature": req.temperature,
                "maxTokens": req.max_tokens,
                "thinking": req.thinking,
            }))
            .send()
            .await
            .unwrap();
        assert!(resp.status().is_success());
        let joined = resp.text().await.unwrap();
        assert_eq!(attempts.load(Ordering::SeqCst), 2, "must failover from bad-key to good-key");
        assert!(joined.contains("先检查选中图层"), "{joined}");
        assert!(joined.contains("我先读取"), "{joined}");
        assert!(joined.contains("get_selection"), "{joined}");
        assert!(joined.contains("155"), "{joined}");
        assert!(joined.contains("\"key_index\":1"), "{joined}");
        assert!(joined.contains("\"type\":\"done\""), "{joined}");
    }

    #[tokio::test]
    async fn anthropic_stream_parses_thinking_text_and_tool_use() {
        let app = Router::new().route(
            "/v1/messages",
            post(|| async {
                let sse = concat!(
                    "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":88}}}\n\n",
                    "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":0,\"content_block\":{\"type\":\"thinking\",\"thinking\":\"\"}}\n\n",
                    "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"分析排版\"}}\n\n",
                    "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":1,\"content_block\":{\"type\":\"text\",\"text\":\"\"}}\n\n",
                    "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"text_delta\",\"text\":\"马上调整按钮圆角。\"}}\n\n",
                    "event: content_block_start\ndata: {\"type\":\"content_block_start\",\"index\":2,\"content_block\":{\"type\":\"tool_use\",\"id\":\"toolu_1\",\"name\":\"design_batch_apply\",\"input\":{}}}\n\n",
                    "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":2,\"delta\":{\"type\":\"input_json_delta\",\"partial_json\":\"{\\\"params\\\":{}}\"}}\n\n",
                    "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"tool_use\"},\"usage\":{\"output_tokens\":42}}\n\n"
                );
                (
                    axum::http::StatusCode::OK,
                    [(axum::http::header::CONTENT_TYPE, "text/event-stream")],
                    sse.to_string(),
                )
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        let provider = Provider {
            id: "ant".into(),
            name: "Anthropic".into(),
            kind: ProviderKind::TokenPlan,
            base_url: format!("http://{addr}"),
            secret: "sk-ant".into(),
            model: "claude-sonnet-4-5".into(),
            wire: Wire::Anthropic,
            ..Provider::default()
        };
        let req = ChatStreamRequest {
            session_id: "s-ant".into(),
            provider_id: None,
            model: None,
            system: "sys".into(),
            messages: vec![ChatMessage {
                role: "user".into(),
                content: "把圆角改大".into(),
                reasoning: None,
                images: vec![],
                tool_calls: vec![],
                tool_call_id: None,
                tool_name: None,
            }],
            tools: vec![ToolSpec {
                name: "design_batch_apply".into(),
                description: "Apply batch".into(),
                input_schema: json!({ "type": "object", "properties": {} }),
            }],
            temperature: None,
            max_tokens: Some(1024),
            thinking: None,
        };
        let core = crate::AgentCore::from_providers(crate::providers::ProviderSet {
            items: vec![provider],
            active: "ant".into(),
        });
        let auth_token = core.auth_token().to_string();
        let agent_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let agent_addr = agent_listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(agent_listener, core.router()).await.unwrap() });

        let resp = reqwest::Client::new()
            .post(format!("http://{agent_addr}/v1/chat/stream"))
            .bearer_auth(&auth_token)
            .json(&json!({
                "sessionId": req.session_id,
                "system": req.system,
                "messages": req.messages,
                "tools": req.tools,
                "maxTokens": req.max_tokens,
            }))
            .send()
            .await
            .unwrap();
        assert!(resp.status().is_success());
        let joined = resp.text().await.unwrap();
        assert!(joined.contains("分析排版"), "{joined}");
        assert!(joined.contains("马上调整按钮圆角"), "{joined}");
        assert!(joined.contains("design_batch_apply"), "{joined}");
        assert!(joined.contains("130"), "{joined}");
    }

    #[tokio::test]
    async fn openai_responses_and_gemini_streams_work_end_to_end() {
        let app = Router::new()
            .route(
                "/v1/responses",
                post(|| async {
                    let sse = concat!(
                        "event: response.output_text.delta\ndata: {\"type\":\"response.output_text.delta\",\"delta\":\"Responses OK\"}\n\n",
                        "event: response.completed\ndata: {\"type\":\"response.completed\",\"response\":{\"usage\":{\"input_tokens\":10,\"output_tokens\":5,\"total_tokens\":15}}}\n\n"
                    );
                    (axum::http::StatusCode::OK, [(axum::http::header::CONTENT_TYPE, "text/event-stream")], sse.to_string())
                }),
            )
            .route(
                "/v1beta/models/{model_action}",
                post(|| async {
                    let sse = "data: {\"candidates\":[{\"content\":{\"parts\":[{\"text\":\"Gemini OK\"}]}}],\"usageMetadata\":{\"promptTokenCount\":9,\"candidatesTokenCount\":4,\"totalTokenCount\":13}}\n\n";
                    (axum::http::StatusCode::OK, [(axum::http::header::CONTENT_TYPE, "text/event-stream")], sse.to_string())
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        let base_req = ChatStreamRequest {
            session_id: "s-proto".into(),
            provider_id: None,
            model: None,
            system: "sys".into(),
            messages: vec![ChatMessage {
                role: "user".into(),
                content: "hello".into(),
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
        };

        let resp_provider = Provider {
            id: "oai".into(),
            name: "OpenAI".into(),
            kind: ProviderKind::Api,
            base_url: format!("http://{addr}/v1"),
            secret: "sk-1".into(),
            model: "gpt-5".into(),
            wire: Wire::OpenaiResponses,
            ..Provider::default()
        };
        let (tx, mut rx) = mpsc::channel(16);
        run_stream_step(reqwest::Client::new(), resp_provider, base_req.clone(), Arc::new(AtomicBool::new(false)), std::path::PathBuf::new(), tx).await;
        let mut out1 = String::new();
        while let Some(Ok(ev)) = rx.recv().await { out1.push_str(&format!("{ev:?}")); }
        assert!(out1.contains("Responses OK"), "{out1}");

        let gem_provider = Provider {
            id: "gem".into(),
            name: "Gemini".into(),
            kind: ProviderKind::Api,
            base_url: format!("http://{addr}/v1beta"),
            secret: "gem-key".into(),
            model: "gemini-2.5-pro".into(),
            wire: Wire::Gemini,
            ..Provider::default()
        };
        let (tx2, mut rx2) = mpsc::channel(16);
        run_stream_step(reqwest::Client::new(), gem_provider, base_req, Arc::new(AtomicBool::new(false)), std::path::PathBuf::new(), tx2).await;
        let mut out2 = String::new();
        while let Some(Ok(ev)) = rx2.recv().await { out2.push_str(&format!("{ev:?}")); }
        assert!(out2.contains("Gemini OK"), "{out2}");
    }

    #[test]
    fn typed_event_decoders_accept_escaped_strings_and_raw_arguments() {
        let openai = r#"{"choices":[{"delta":{"content":"line1\nline2 \"quoted\" 你好","tool_calls":[{"index":1,"id":"call_9","function":{"name":"design_batch_apply","arguments":"{\"params\":{\"x\":1}}"}}]},"finish_reason":"tool_calls"}],"usage":null}"#;
        let chunk: OpenAiChatChunk<'_> = serde_json::from_str(openai).unwrap();
        let choice = &chunk.choices.as_ref().unwrap()[0];
        assert_eq!(choice.finish_reason.as_deref(), Some("tool_calls"));
        let delta = choice.delta.as_ref().unwrap();
        assert_eq!(delta.content.as_deref(), Some("line1\nline2 \"quoted\" 你好"));
        let call = &delta.tool_calls.as_ref().unwrap()[0];
        assert_eq!(call.index, Some(1));
        assert_eq!(call.id.as_deref(), Some("call_9"));
        let function = call.function.as_ref().unwrap();
        assert_eq!(function.name.as_deref(), Some("design_batch_apply"));
        assert_eq!(function.arguments.as_deref(), Some("{\"params\":{\"x\":1}}"));

        let anthropic = r#"{"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\"params\":{\"x\":1}}"}}"#;
        let chunk: AnthropicChunk<'_> = serde_json::from_str(anthropic).unwrap();
        assert_eq!(chunk.kind.as_deref(), Some("content_block_delta"));
        let delta = chunk.delta.as_ref().unwrap();
        assert_eq!(delta.kind.as_deref(), Some("input_json_delta"));
        assert_eq!(delta.partial_json.as_deref(), Some("{\"params\":{\"x\":1}}"));

        let responses = r#"{"type":"response.output_item.added","item":{"type":"function_call","id":"fc1","call_id":"call_1","name":"design_batch_apply","arguments":"{\"params\":{}}"}}"#;
        let chunk: ResponsesChunk<'_> = serde_json::from_str(responses).unwrap();
        assert_eq!(chunk.kind.as_deref(), Some("response.output_item.added"));
        let item = chunk.item.as_ref().unwrap();
        assert_eq!(item.kind.as_deref(), Some("function_call"));
        assert_eq!(item.call_id.as_deref(), Some("call_1"));
        assert_eq!(item.arguments.as_deref(), Some("{\"params\":{}}"));

        let gemini = r#"{"candidates":[{"content":{"parts":[{"text":"thinking first","thought":true},{"functionCall":{"name":"design_batch_apply","args":{"params":{"x":1}}}}]}}],"usageMetadata":{"promptTokenCount":3,"candidatesTokenCount":4,"totalTokenCount":7,"cachedContentTokenCount":1}}"#;
        let chunk: GeminiChunk<'_> = serde_json::from_str(gemini).unwrap();
        let usage = chunk.usage_metadata.as_ref().unwrap();
        assert_eq!(usage.prompt_token_count, Some(3));
        assert_eq!(usage.candidates_token_count, Some(4));
        assert_eq!(usage.total_token_count, Some(7));
        assert_eq!(usage.cached_content_token_count, Some(1));
        let parts = chunk.candidates.as_ref().unwrap()[0]
            .content
            .as_ref()
            .unwrap()
            .parts
            .as_ref()
            .unwrap();
        assert_eq!(parts[0].text.as_deref(), Some("thinking first"));
        assert_eq!(parts[0].thought, Some(true));
        let call = parts[1].function_call.as_ref().unwrap();
        assert_eq!(call.name.as_deref(), Some("design_batch_apply"));
        let args: Value = serde_json::from_str(call.args.unwrap().get()).unwrap();
        assert_eq!(args, json!({"params": {"x": 1}}));
    }

    fn privacy_request(tool_arguments: Value) -> ChatStreamRequest {
        ChatStreamRequest {
            session_id: "privacy".into(),
            provider_id: None,
            model: None,
            system: "clean system prompt".into(),
            messages: vec![
                ChatMessage {
                    role: "assistant".into(),
                    content: "clean assistant text".into(),
                    reasoning: Some("clean reasoning text".into()),
                    images: vec![],
                    tool_calls: vec![StreamToolCall {
                        id: "call_1".into(),
                        name: "design_batch_apply".into(),
                        arguments: tool_arguments,
                    }],
                    tool_call_id: None,
                    tool_name: None,
                },
                ChatMessage {
                    role: "user".into(),
                    content: "clean user text".into(),
                    reasoning: None,
                    images: vec![],
                    tool_calls: vec![],
                    tool_call_id: None,
                    tool_name: None,
                },
            ],
            tools: vec![],
            temperature: None,
            max_tokens: None,
            thinking: None,
        }
    }

    #[test]
    fn privacy_wrapper_reuses_clean_requests_and_masks_nested_tool_arguments() {
        let cfg = PrivacyConfig::default();
        let clean = Arc::new(privacy_request(json!({"params": {"title": "clean title"}})));
        let (out, restore_map, count, blocked) =
            mask_request_for_cloud_arc(Arc::clone(&clean), &cfg, &[], 42);
        assert!(Arc::ptr_eq(&out, &clean));
        assert!(restore_map.is_empty() && count == 0 && blocked.is_empty());

        let secret = "sk-ant-api03-secretvalue1234567890";
        let dirty = Arc::new(privacy_request(json!({
            "params": { "title": "before", "token": "sk-ant-api03-secretvalue1234567890" }
        })));
        let (masked, restore_map, count, blocked) =
            mask_request_for_cloud_arc(Arc::clone(&dirty), &cfg, &[], 42);
        assert!(!Arc::ptr_eq(&masked, &dirty));
        assert!(count >= 1 && blocked.is_empty());
        assert!(!restore_map.is_empty());
        let masked_text = masked.messages[0].tool_calls[0].arguments.to_string();
        assert!(!masked_text.contains(secret), "{masked_text}");
        let mut restored = masked.messages[0].tool_calls[0].arguments.clone();
        restore_json_value(&mut restored, &restore_map);
        assert_eq!(restored, dirty.messages[0].tool_calls[0].arguments);

        let mut block_cfg = PrivacyConfig::default();
        block_cfg
            .kind_actions
            .insert("API_KEY".into(), crate::privacy::PrivacyAction::Block);
        let (_, _, count, blocked) =
            mask_request_for_cloud_arc(Arc::clone(&dirty), &block_cfg, &[], 42);
        assert!(count >= 1);
        assert_eq!(blocked, vec!["API_KEY".to_string()]);
    }

}
