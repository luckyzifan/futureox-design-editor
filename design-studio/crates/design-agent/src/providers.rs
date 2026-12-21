//! Multiple model endpoints, multi-protocol URL resolution, multi-key pools,
//! upstream model listing, and parallel protocol auto-probing.
//!
//! Protocol URL rules, model list parsing, and multi-key failover semantics are
//! adapted from Cookieboty/nomi-ai (MIT License, Copyright (c) 2026 Cookieboty
//! and contributors). CC Switch (https://github.com/farion1231/cc-switch) is
//! read from `~/.cc-switch/cc-switch.db`.

use std::collections::{BTreeSet, HashMap};
use std::sync::OnceLock;
use std::time::Instant;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::presets::{ProviderQuirks, find_preset};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum ProviderKind {
    #[default]
    Api,
    TokenPlan,
    CcSwitch,
    Local,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum Wire {
    #[default]
    OpenaiChat,
    OpenaiResponses,
    Anthropic,
    Gemini,
}

impl Wire {
    pub fn key(self) -> &'static str {
        match self {
            Wire::OpenaiChat => "chat",
            Wire::OpenaiResponses => "responses",
            Wire::Anthropic => "messages",
            Wire::Gemini => "gemini",
        }
    }

    pub fn from_wire_str(value: &str) -> Option<Self> {
        match value.trim().to_ascii_lowercase().as_str() {
            "openai_chat" | "openai-chat" | "chat" => Some(Wire::OpenaiChat),
            "openai_responses" | "openai-responses" | "responses" => Some(Wire::OpenaiResponses),
            "anthropic" | "messages" => Some(Wire::Anthropic),
            "gemini" | "google" => Some(Wire::Gemini),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Provider {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub kind: ProviderKind,
    #[serde(default)]
    pub base_url: String,
    #[serde(default)]
    pub secret: String,
    /// Optional multi-key failover pool (sequential fallback on 401/402/403/429 before first byte).
    #[serde(default)]
    pub secrets: Vec<String>,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub wire: Wire,
    /// `app_type:provider_id` inside a CC Switch database. Empty for API and token-plan rows saved here.
    #[serde(default)]
    pub profile_id: String,
    /// Optional preset id (e.g. `deepseek`, `zhipu-coding`, `qwen-coding`).
    #[serde(default)]
    pub preset_id: String,
    /// When true, `base_url` is sent verbatim without appending protocol path suffixes.
    #[serde(default)]
    pub full_url: bool,
    /// Optional multi-protocol endpoint map (`chat` / `responses` / `messages` / `gemini`).
    #[serde(default)]
    pub urls: HashMap<String, String>,
    /// Optional provider quirks (`maxTools`, `dropParams`, `reasoningPassback`, `extraBody`).
    #[serde(default)]
    pub quirks: Option<ProviderQuirks>,
    /// Cached or configured model IDs for quick switching in the composer model picker.
    #[serde(default)]
    pub models: Vec<String>,
    /// Whether this entry uses a Coding Plan subscription key.
    #[serde(default)]
    pub coding_plan: bool,
    /// Optional custom HTTP headers.
    #[serde(default)]
    pub headers: HashMap<String, String>,
}

/// Extracts canonical `(scheme, host, port)` origin tuple from an `http(s)` URL.
/// Rejects URLs carrying `userinfo@` so stored credentials are never matched
/// against ambiguous authorities.
pub fn url_origin_key(raw: &str) -> Option<(String, String, u16)> {
    let parsed = reqwest::Url::parse(raw.trim()).ok()?;
    let scheme = parsed.scheme().to_ascii_lowercase();
    if scheme != "http" && scheme != "https" {
        return None;
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return None;
    }
    let host = parsed.host_str()?.to_ascii_lowercase();
    let port = parsed.port_or_known_default()?;
    Some((scheme, host, port))
}

impl Provider {
    /// Returns true if `target_url` has the exact same `(scheme, host, port)`
    /// origin as this provider's saved `base_url` or one of its saved `urls`.
    pub fn matches_saved_origin(&self, target_url: &str) -> bool {
        let Some(target) = url_origin_key(target_url) else {
            return false;
        };
        if url_origin_key(&self.base_url).as_ref() == Some(&target) {
            return true;
        }
        self.urls
            .values()
            .filter(|u| !u.trim().is_empty())
            .any(|u| url_origin_key(u).as_ref() == Some(&target))
    }

    /// Returns all non-empty API keys in priority order. If no key is set (e.g. Ollama / LM Studio),
    /// returns a single empty string so keyless requests still execute once.
    pub fn effective_secrets(&self) -> Vec<String> {
        let mut out = Vec::new();
        for key in &self.secrets {
            let trimmed = key.trim();
            if !trimmed.is_empty() && !out.iter().any(|existing: &String| existing == trimmed) {
                out.push(trimmed.to_string());
            }
        }
        let primary = self.secret.trim();
        if !primary.is_empty() && !out.iter().any(|existing| existing == primary) {
            out.insert(0, primary.to_string());
        }
        if out.is_empty() {
            out.push(String::new());
        }
        out
    }

    pub fn has_any_secret(&self) -> bool {
        !self.secret.trim().is_empty() || self.secrets.iter().any(|k| !k.trim().is_empty())
    }

    pub fn secret_count(&self) -> usize {
        let mut keys: Vec<&str> = Vec::new();
        let primary = self.secret.trim();
        if !primary.is_empty() {
            keys.push(primary);
        }
        for key in &self.secrets {
            let trimmed = key.trim();
            if !trimmed.is_empty() && !keys.contains(&trimmed) {
                keys.push(trimmed);
            }
        }
        keys.len()
    }

    /// Resolves quirks explicitly stored on the provider, falling back to preset metadata if linked.
    pub fn effective_quirks(&self) -> ProviderQuirks {
        if let Some(quirks) = &self.quirks {
            return quirks.clone();
        }
        if !self.preset_id.is_empty() {
            if let Some(preset) = find_preset(&self.preset_id) {
                if let Some(quirks) = &preset.quirks {
                    return quirks.clone();
                }
            }
        }
        ProviderQuirks::default()
    }

    /// Resolves base URL for the active wire protocol, honoring multi-protocol `urls` overrides.
    pub fn base_for_wire(&self, wire: Wire) -> &str {
        if !self.full_url {
            if let Some(specific) = self
                .urls
                .get(wire.key())
                .map(String::as_str)
                .filter(|u| !u.trim().is_empty())
            {
                return specific;
            }
        }
        &self.base_url
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct ProviderView {
    pub id: String,
    pub name: String,
    pub kind: ProviderKind,
    pub model: String,
    pub base_url: String,
    pub active: bool,
    pub has_secret: bool,
    pub wire: Wire,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub preset_id: String,
    pub coding_plan: bool,
    pub full_url: bool,
    pub key_count: usize,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub models: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct ProviderSet {
    pub items: Vec<Provider>,
    pub active: String,
}

pub(crate) fn local_provider() -> Provider {
    Provider {
        id: "local".into(),
        name: "本机模式".into(),
        kind: ProviderKind::Local,
        base_url: String::new(),
        secret: String::new(),
        model: "本机规则".into(),
        wire: Wire::OpenaiChat,
        ..Provider::default()
    }
}

/// `local` is the supported mode when no external model secret is active.
pub(crate) fn availability(set: &ProviderSet) -> (&'static str, String) {
    match set.active() {
        Some(provider) if provider.kind == ProviderKind::Local => ("local", "本机模式".into()),
        Some(provider) => ("configured", provider.name.clone()),
        None => ("unavailable", "设计助手不可用".into()),
    }
}

impl ProviderSet {
    pub fn from_env() -> Self {
        let mut items = vec![local_provider()];
        if let Some(provider) = env_provider(
            "grok",
            "Grok",
            ProviderKind::Api,
            "GROK_ASSISTANT_BASE_URL",
            "GROK_ASSISTANT_API_KEY",
            "GROK_ASSISTANT_MODEL",
            "grok-4",
        ) {
            items.push(provider);
        }
        if let Some(provider) = env_provider(
            "api",
            "API",
            ProviderKind::Api,
            "DESIGN_AGENT_API_BASE_URL",
            "DESIGN_AGENT_API_KEY",
            "DESIGN_AGENT_API_MODEL",
            "gpt-4.1",
        ) {
            items.push(provider);
        }
        if let Some(provider) = env_provider(
            "token-plan",
            "Token plan",
            ProviderKind::TokenPlan,
            "DESIGN_AGENT_TOKEN_PLAN_URL",
            "DESIGN_AGENT_TOKEN_PLAN_TOKEN",
            "DESIGN_AGENT_TOKEN_PLAN_MODEL",
            "token-plan",
        ) {
            items.push(provider);
        }
        items.push(Provider {
            id: "ccswitch".into(),
            name: "CC Switch".into(),
            kind: ProviderKind::CcSwitch,
            base_url: std::env::var("CCSWITCH_PROXY_URL")
                .unwrap_or_else(|_| "http://127.0.0.1:15721/v1".into()),
            secret: std::env::var("CCSWITCH_PROXY_TOKEN").unwrap_or_default(),
            model: std::env::var("CCSWITCH_MODEL").unwrap_or_else(|_| "gpt-5.4".into()),
            wire: Wire::OpenaiChat,
            ..Provider::default()
        });
        let active = startup_active(&items).to_string();
        Self { items, active }
    }

    pub fn active(&self) -> Option<&Provider> {
        self.items.iter().find(|item| item.id == self.active)
    }

    pub fn get(&self, id: &str) -> Option<&Provider> {
        self.items.iter().find(|item| item.id == id)
    }

    pub fn views(&self) -> Vec<ProviderView> {
        self.items
            .iter()
            .map(|item| ProviderView {
                id: item.id.clone(),
                name: item.name.clone(),
                kind: item.kind,
                model: item.model.clone(),
                base_url: item.base_url.clone(),
                active: item.id == self.active,
                has_secret: item.has_any_secret(),
                wire: item.wire,
                preset_id: item.preset_id.clone(),
                coding_plan: item.coding_plan,
                full_url: item.full_url,
                key_count: item.secret_count(),
                models: item.models.clone(),
            })
            .collect()
    }

    pub fn upsert(&mut self, provider: Provider) -> Result<(), String> {
        self.upsert_with_clear_secret(provider, false)
    }

    pub fn upsert_with_clear_secret(
        &mut self,
        mut provider: Provider,
        clear_secret: bool,
    ) -> Result<(), String> {
        // Hydrate preset defaults (urls, quirks, coding_plan) when preset_id is supplied
        if !provider.preset_id.is_empty() {
            if let Some(preset) = find_preset(&provider.preset_id) {
                if provider.urls.is_empty() && !preset.urls.is_empty() {
                    provider.urls = preset.urls.clone();
                }
                if provider.quirks.is_none() {
                    provider.quirks = preset.quirks.clone();
                }
                if preset.coding_plan {
                    provider.coding_plan = true;
                }
            }
        }
        validate(&provider)?;
        if clear_secret {
            provider.secret.clear();
            provider.secrets.clear();
        }
        if provider.kind == ProviderKind::Local {
            provider.secret.clear();
            provider.secrets.clear();
            provider.base_url.clear();
        }
        let id = provider.id.clone();
        if let Some(existing) = self.items.iter_mut().find(|item| item.id == id) {
            if !clear_secret {
                let omitting_secret = provider.secret.trim().is_empty()
                    && provider.secrets.iter().all(|s| s.trim().is_empty());
                if omitting_secret
                    && existing.has_any_secret()
                    && provider.kind != ProviderKind::Local
                {
                    let base_matches = existing.matches_saved_origin(&provider.base_url);
                    let urls_match = provider
                        .urls
                        .values()
                        .filter(|u| !u.trim().is_empty())
                        .all(|u| existing.matches_saved_origin(u));
                    if !base_matches || !urls_match {
                        return Err(
                            "修改接口地址源站时必须重新提供密钥，不能沿用原源站保存的密钥。".into(),
                        );
                    }
                    provider.secret = existing.secret.clone();
                    provider.secrets = existing.secrets.clone();
                } else if omitting_secret && provider.kind != ProviderKind::Local {
                    provider.secret = existing.secret.clone();
                    provider.secrets = existing.secrets.clone();
                }
            }
            if provider.models.is_empty() && !existing.models.is_empty() {
                provider.models = existing.models.clone();
            }
            *existing = provider;
        } else {
            self.items.push(provider);
        }
        if self.active.is_empty() {
            self.active = id;
        }
        Ok(())
    }

    pub fn activate(&mut self, id: &str) -> Result<(), String> {
        self.activate_with_profile(id, "")
    }

    pub fn activate_with_profile(&mut self, id: &str, profile_id: &str) -> Result<(), String> {
        let Some(item) = self.items.iter_mut().find(|item| item.id == id) else {
            return Err(format!("unknown provider {id}"));
        };
        if !profile_id.is_empty() {
            if item.kind != ProviderKind::CcSwitch {
                return Err(
                    "a CC Switch profile can only be selected on the CC Switch connection".into(),
                );
            }
            if !profile_id.contains(':') || profile_id.len() > 160 {
                return Err("CC Switch profile id must look like app:provider".into());
            }
            item.profile_id = profile_id.to_string();
        }
        self.active = id.to_string();
        Ok(())
    }

    /// Drops a saved connection. The returned id is the connection the next turn
    /// must use: the previous one when it is still present, otherwise local.
    pub fn remove(&mut self, id: &str) -> Result<String, String> {
        if id == "local" {
            return Err("the local assistant stays available".into());
        }
        let before = self.items.len();
        self.items.retain(|item| item.id != id);
        if self.items.len() == before {
            return Err(format!("unknown provider {id}"));
        }
        if self.active == id || self.items.iter().all(|item| item.id != self.active) {
            self.active = "local".into();
        }
        Ok(self.active.clone())
    }
}

fn env_provider(
    id: &str,
    name: &str,
    kind: ProviderKind,
    url_key: &str,
    secret_key: &str,
    model_key: &str,
    default_model: &str,
) -> Option<Provider> {
    let secret = std::env::var(secret_key).unwrap_or_default();
    let base_url = std::env::var(url_key).unwrap_or_default();
    if secret.is_empty() || base_url.is_empty() {
        return None;
    }
    Some(Provider {
        id: id.into(),
        name: name.into(),
        kind,
        base_url,
        secret,
        model: std::env::var(model_key).unwrap_or_else(|_| default_model.into()),
        wire: Wire::OpenaiChat,
        ..Provider::default()
    })
}

pub(crate) fn startup_active(items: &[Provider]) -> &'static str {
    if items.iter().any(|item| item.id == "grok") {
        "grok"
    } else {
        "local"
    }
}

pub fn validate(provider: &Provider) -> Result<(), String> {
    if !provider
        .id
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_')
        || provider.id.is_empty()
        || provider.id.len() > 64
    {
        return Err("provider id must be 1–64 letters, numbers, - or _".into());
    }
    if provider.name.trim().is_empty() || provider.name.chars().count() > 80 {
        return Err("provider name must be 1–80 characters".into());
    }
    if provider.model.trim().is_empty() || provider.model.len() > 160 {
        return Err("model name must be 1–160 characters".into());
    }
    if provider.secret.len() > 512 || provider.secret.chars().any(|ch| ch.is_control()) {
        return Err("secret must be a single line of at most 512 characters".into());
    }
    if provider.secrets.len() > 16 {
        return Err("at most 16 fallback keys are supported".into());
    }
    for key in &provider.secrets {
        if key.len() > 512 || key.chars().any(|ch| ch.is_control()) {
            return Err(
                "each fallback secret must be a single line of at most 512 characters".into(),
            );
        }
    }
    if provider.kind != ProviderKind::Local {
        let url = &provider.base_url;
        if !(url.starts_with("http://") || url.starts_with("https://"))
            || url.len() > 360
            || url.chars().any(|ch| ch.is_control())
            || reqwest::Url::parse(url.trim()).is_err()
        {
            return Err("base URL must be an http(s) URL".into());
        }
        for u in provider.urls.values().filter(|u| !u.trim().is_empty()) {
            if !(u.starts_with("http://") || u.starts_with("https://"))
                || u.len() > 360
                || u.chars().any(|ch| ch.is_control())
                || reqwest::Url::parse(u.trim()).is_err()
            {
                return Err("protocol override URL must be an http(s) URL".into());
            }
        }
    }
    Ok(())
}

/// OpenAI Chat Completions endpoint resolution.
/// Preserves versioned paths like `/api/paas/v4`, `/api/v3`, `/compatible-mode/v1`, `/v1`.
#[cfg(test)]
pub fn chat_url(base: &str) -> String {
    chat_url_opts(base, false)
}

pub fn chat_url_opts(base: &str, full_url: bool) -> String {
    let base = base.trim().trim_end_matches('/');
    if full_url || base.ends_with("/chat/completions") {
        return base.to_string();
    }
    if has_version_or_api_suffix(base) {
        format!("{base}/chat/completions")
    } else {
        format!("{base}/v1/chat/completions")
    }
}

pub fn responses_url(base: &str, full_url: bool) -> String {
    let base = base.trim().trim_end_matches('/');
    if full_url || base.ends_with("/responses") {
        return base.to_string();
    }
    if has_version_or_api_suffix(base) {
        format!("{base}/responses")
    } else {
        format!("{base}/v1/responses")
    }
}

#[cfg(test)]
pub fn anthropic_url(base: &str) -> String {
    anthropic_url_opts(base, false)
}

pub fn anthropic_url_opts(base: &str, full_url: bool) -> String {
    let base = base.trim().trim_end_matches('/');
    if full_url || base.ends_with("/messages") {
        return base.to_string();
    }
    if base.ends_with("/v1") {
        format!("{base}/messages")
    } else {
        format!("{base}/v1/messages")
    }
}

pub fn gemini_url(base: &str, model: &str, stream: bool, full_url: bool) -> String {
    let base = base.trim().trim_end_matches('/');
    if full_url {
        return base.to_string();
    }
    let clean_model = model.trim().trim_start_matches("models/");
    let root = if base.ends_with("/v1beta") || base.ends_with("/v1") {
        base.to_string()
    } else if base.ends_with("/v1beta/openai") {
        base.trim_end_matches("/openai").to_string()
    } else {
        format!("{base}/v1beta")
    };
    if stream {
        format!("{root}/models/{clean_model}:streamGenerateContent?alt=sse")
    } else {
        format!("{root}/models/{clean_model}:generateContent")
    }
}

pub fn models_url(wire: Wire, base: &str, full_url: bool) -> String {
    let mut base = base.trim().trim_end_matches('/').to_string();
    if full_url {
        for suffix in ["/chat/completions", "/responses", "/messages"] {
            if base.to_ascii_lowercase().ends_with(suffix) {
                base.truncate(base.len() - suffix.len());
                break;
            }
        }
    }
    match wire {
        Wire::Anthropic => {
            if base.ends_with("/v1") {
                format!("{base}/models")
            } else {
                format!("{base}/v1/models")
            }
        }
        Wire::Gemini => {
            let root = if base.ends_with("/v1beta") || base.ends_with("/v1") {
                base
            } else if base.ends_with("/v1beta/openai") {
                base.trim_end_matches("/openai").to_string()
            } else {
                format!("{base}/v1beta")
            };
            format!("{root}/models")
        }
        Wire::OpenaiChat | Wire::OpenaiResponses => {
            if has_version_or_api_suffix(&base) {
                format!("{base}/models")
            } else {
                format!("{base}/v1/models")
            }
        }
    }
}

fn has_version_or_api_suffix(base: &str) -> bool {
    let lower = base.to_ascii_lowercase();
    if lower.ends_with("/openai") {
        return true;
    }
    if let Some(last) = lower.rsplit('/').next() {
        if last.starts_with('v')
            && last.len() >= 2
            && last[1..].chars().next().is_some_and(|c| c.is_ascii_digit())
        {
            return true;
        }
    }
    false
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FetchedModel {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owned_by: Option<String>,
}

/// Parses model lists across OpenAI, Anthropic, Ollama, Gemini, and bare array responses.
pub fn parse_model_list(json: &Value) -> Vec<FetchedModel> {
    let items: &[Value] = if let Some(arr) = json.as_array() {
        arr
    } else if let Some(arr) = json.get("data").and_then(Value::as_array) {
        arr
    } else if let Some(arr) = json.get("models").and_then(Value::as_array) {
        arr
    } else {
        return Vec::new();
    };
    let mut seen = BTreeSet::new();
    let mut out = Vec::new();
    for item in items {
        let raw_id = if let Some(s) = item.as_str() {
            s.trim().to_string()
        } else {
            ["id", "model", "name"]
                .iter()
                .find_map(|key| {
                    item.get(*key)
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                })
                .unwrap_or("")
                .to_string()
        };
        if raw_id.is_empty() {
            continue;
        }
        let id = raw_id
            .strip_prefix("models/")
            .unwrap_or(&raw_id)
            .to_string();
        if !seen.insert(id.clone()) {
            continue;
        }
        let name = item
            .get("display_name")
            .or_else(|| item.get("displayName"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let owned_by = item
            .get("owned_by")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        out.push(FetchedModel { id, name, owned_by });
    }
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out
}

pub async fn fetch_upstream_models(
    http: &reqwest::Client,
    wire: Wire,
    base_url: &str,
    secret: &str,
    full_url: bool,
) -> Result<Vec<FetchedModel>, String> {
    if !(base_url.starts_with("http://") || base_url.starts_with("https://")) {
        return Err("base URL must be an http(s) URL".into());
    }
    let url = models_url(wire, base_url, full_url);
    let mut req = http.get(&url).header("accept", "application/json");
    if !secret.trim().is_empty() {
        match wire {
            Wire::Anthropic => {
                req = req
                    .header("x-api-key", secret.trim())
                    .header("anthropic-version", "2023-06-01");
            }
            Wire::Gemini => {
                req = req.header("x-goog-api-key", secret.trim());
            }
            Wire::OpenaiChat | Wire::OpenaiResponses => {
                req = req.bearer_auth(secret.trim());
            }
        }
    } else if wire == Wire::Anthropic {
        req = req.header("anthropic-version", "2023-06-01");
    }
    let resp = req
        .timeout(std::time::Duration::from_secs(12))
        .send()
        .await
        .map_err(|e| format!("拉取模型列表失败：{e}"))?;
    let status = resp.status();
    if !status.is_success() {
        return Err(format!("模型列表接口返回 HTTP {}", status.as_u16()));
    }
    let body: Value = resp
        .json()
        .await
        .map_err(|_| "模型列表响应不是合法 JSON".to_string())?;
    Ok(parse_model_list(&body))
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeRequest {
    #[serde(default)]
    pub provider_id: Option<String>,
    #[serde(default)]
    pub preset_id: Option<String>,
    #[serde(default)]
    pub base_url: Option<String>,
    #[serde(default)]
    pub secret: Option<String>,
    #[serde(default)]
    pub wire: Option<Wire>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub full_url: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WireProbeResult {
    pub wire: Wire,
    pub url: String,
    pub reachable: bool,
    pub authenticated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<u16>,
    pub latency_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeResponse {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub recommended_wire: Option<Wire>,
    pub detected_urls: HashMap<String, String>,
    pub results: Vec<WireProbeResult>,
    pub models: Vec<FetchedModel>,
    pub detail: String,
}

/// Probes candidate protocol routes in parallel (inspired by nomi-ai `gateway/probe/detect.go`)
/// and fetches upstream `/models` when available.
pub async fn probe_endpoint(
    http: &reqwest::Client,
    req: &ProbeRequest,
    fallback_provider: Option<&Provider>,
) -> ProbeResponse {
    let base = req
        .base_url
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| fallback_provider.map(|p| p.base_for_wire(req.wire.unwrap_or(p.wire))))
        .unwrap_or("")
        .trim();
    let explicit_secret = req
        .secret
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let using_saved_secret =
        explicit_secret.is_none() && fallback_provider.is_some_and(|p| p.has_any_secret());
    if using_saved_secret {
        let saved = fallback_provider.expect("checked is_some_and");
        if !saved.matches_saved_origin(base) {
            return ProbeResponse {
                ok: false,
                recommended_wire: None,
                detected_urls: HashMap::new(),
                results: vec![],
                models: vec![],
                detail: "拒绝向偏离已存源站的地址发送已保存的密钥，请重新填写密钥。".into(),
            };
        }
    }
    let secret = explicit_secret
        .or_else(|| {
            fallback_provider.and_then(|p| {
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
        .unwrap_or("")
        .to_string();
    let preset = req
        .preset_id
        .as_deref()
        .or_else(|| fallback_provider.map(|p| p.preset_id.as_str()))
        .and_then(|id| if id.is_empty() { None } else { find_preset(id) });

    if !(base.starts_with("http://") || base.starts_with("https://")) {
        return ProbeResponse {
            ok: false,
            recommended_wire: None,
            detected_urls: HashMap::new(),
            results: vec![],
            models: vec![],
            detail: "请填写 http:// 或 https:// 接口地址".into(),
        };
    }

    let mut candidates: Vec<(Wire, String)> = Vec::new();
    let mut add_candidate = |wire: Wire, base_candidate: String| {
        if base_candidate.trim().is_empty() || candidates.iter().any(|(w, _)| *w == wire) {
            return;
        }
        // When reusing a saved secret, never probe a preset/candidate URL on a different origin.
        if using_saved_secret
            && !fallback_provider.is_some_and(|saved| saved.matches_saved_origin(&base_candidate))
        {
            return;
        }
        candidates.push((wire, base_candidate));
    };
    if let Some(w) = req.wire {
        add_candidate(w, base.to_string());
    }
    if let Some(p) = &preset {
        for (k, v) in &p.urls {
            if let Some(w) = Wire::from_wire_str(k) {
                add_candidate(w, v.clone());
            }
        }
    }
    if !req.full_url {
        add_candidate(Wire::OpenaiChat, base.to_string());
        add_candidate(Wire::OpenaiResponses, base.to_string());
        add_candidate(Wire::Anthropic, base.to_string());
        if base.contains("generativelanguage.googleapis.com") || req.wire == Some(Wire::Gemini) {
            add_candidate(Wire::Gemini, base.to_string());
        }
    }

    let test_model = req
        .model
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            fallback_provider
                .map(|p| p.model.as_str())
                .filter(|s| !s.is_empty())
        })
        .or_else(|| {
            preset
                .as_ref()
                .map(|p| p.default_model.as_str())
                .filter(|s| !s.is_empty())
        })
        .unwrap_or("probe-check")
        .to_string();

    let mut set = tokio::task::JoinSet::new();
    for (idx, (wire, candidate_base)) in candidates.into_iter().enumerate() {
        let http = http.clone();
        let secret = secret.clone();
        let test_model = test_model.clone();
        let full_url = req.full_url;
        set.spawn(async move {
            let result =
                probe_one_wire(&http, wire, &candidate_base, &secret, &test_model, full_url).await;
            (idx, candidate_base, result)
        });
    }

    let mut collected = Vec::new();
    while let Some(joined) = set.join_next().await {
        if let Ok(item) = joined {
            collected.push(item);
        }
    }
    collected.sort_by_key(|(idx, _, _)| *idx);

    let mut results = Vec::new();
    let mut detected_urls = HashMap::new();
    let mut recommended_wire: Option<Wire> = None;

    for (_, candidate_base, result) in collected {
        if result.reachable {
            detected_urls
                .entry(result.wire.key().to_string())
                .or_insert(candidate_base);
            if recommended_wire.is_none()
                || (result.authenticated
                    && !results.iter().any(|r: &WireProbeResult| r.authenticated))
            {
                recommended_wire = Some(result.wire);
            }
        }
        results.push(result);
    }

    let fetch_wire = recommended_wire.or(req.wire).unwrap_or(Wire::OpenaiChat);
    let fetch_base = detected_urls
        .get(fetch_wire.key())
        .map(String::as_str)
        .unwrap_or(base);
    let models = fetch_upstream_models(http, fetch_wire, fetch_base, &secret, req.full_url)
        .await
        .unwrap_or_default();

    let any_auth = results.iter().any(|r| r.authenticated);
    let any_reach = results.iter().any(|r| r.reachable);
    let ok = any_auth || !models.is_empty() || (secret.is_empty() && any_reach);
    let detail = if any_auth {
        format!(
            "探测成功：已识别 {} 条可用协议，拉取到 {} 个模型。",
            detected_urls.len(),
            models.len()
        )
    } else if any_reach && !secret.is_empty() {
        "端点可达，但鉴权被拒绝（请检查 API Key 或套餐额度）。".into()
    } else if any_reach {
        format!(
            "端点可达（未填写密钥），已识别 {} 条协议。",
            detected_urls.len()
        )
    } else {
        "未探测到可用协议，请检查地址与网络连接。".into()
    };

    ProbeResponse {
        ok,
        recommended_wire,
        detected_urls,
        results,
        models,
        detail,
    }
}

async fn probe_one_wire(
    http: &reqwest::Client,
    wire: Wire,
    base: &str,
    secret: &str,
    model: &str,
    full_url: bool,
) -> WireProbeResult {
    let started = Instant::now();
    let url = match wire {
        Wire::OpenaiChat => chat_url_opts(base, full_url),
        Wire::OpenaiResponses => responses_url(base, full_url),
        Wire::Anthropic => anthropic_url_opts(base, full_url),
        Wire::Gemini => gemini_url(base, model, false, full_url),
    };
    let payload = match wire {
        Wire::OpenaiChat => {
            json!({ "model": model, "messages": [{ "role": "user", "content": "hi" }], "max_tokens": 1 })
        }
        Wire::OpenaiResponses => json!({ "model": model, "input": "hi", "max_output_tokens": 1 }),
        Wire::Anthropic => {
            json!({ "model": model, "max_tokens": 1, "messages": [{ "role": "user", "content": "hi" }] })
        }
        Wire::Gemini => {
            json!({ "contents": [{ "role": "user", "parts": [{ "text": "hi" }] }], "generationConfig": { "maxOutputTokens": 1 } })
        }
    };
    let mut req = http
        .post(&url)
        .json(&payload)
        .timeout(std::time::Duration::from_secs(6));
    if !secret.is_empty() {
        match wire {
            Wire::Anthropic => {
                req = req
                    .header("x-api-key", secret)
                    .header("anthropic-version", "2023-06-01");
            }
            Wire::Gemini => {
                req = req.header("x-goog-api-key", secret);
            }
            Wire::OpenaiChat | Wire::OpenaiResponses => {
                req = req.bearer_auth(secret);
            }
        }
    } else if wire == Wire::Anthropic {
        req = req.header("anthropic-version", "2023-06-01");
    }

    match req.send().await {
        Ok(resp) => {
            let status = resp.status().as_u16();
            let _ = resp.bytes().await;
            // 200 = live + authed; 400/422 = route exists + authed (often just placeholder model);
            // 429 = route exists + authed (rate limited); 401/402/403 = route exists, auth/quota issue;
            // 404/405/5xx = route absent or unavailable.
            let reachable = matches!(status, 200..=299 | 400 | 401 | 402 | 403 | 422 | 429);
            let authenticated = matches!(status, 200..=299 | 400 | 422 | 429);
            WireProbeResult {
                wire,
                url,
                reachable,
                authenticated,
                status: Some(status),
                latency_ms: started.elapsed().as_millis() as u64,
            }
        }
        Err(_) => WireProbeResult {
            wire,
            url,
            reachable: false,
            authenticated: false,
            status: None,
            latency_ms: started.elapsed().as_millis() as u64,
        },
    }
}

pub fn tool_schema() -> &'static Value {
    static SCHEMA: OnceLock<Value> = OnceLock::new();
    SCHEMA.get_or_init(|| json!([
        { "type": "function", "function": { "name": "design_agent_read", "description": "Read page names and text already on the target page.", "parameters": { "type": "object", "properties": {}, "additionalProperties": false } } },
        { "type": "function", "function": { "name": "design_agent_generate", "description": "Create one editable page with nav, title, subtitle, three points, button and footer.", "parameters": { "type": "object", "properties": { "title": { "type": "string" }, "subtitle": { "type": "string" }, "features": { "type": "array", "items": { "type": "string" } }, "accent": { "type": "string" } }, "additionalProperties": false } } },
        { "type": "function", "function": { "name": "design_agent_adjust", "description": "Change text, fill, or corner radius on the target page. Name another page in the user message to switch.", "parameters": { "type": "object", "properties": { "text": { "type": "string" }, "fill": { "type": "string" }, "radius": { "type": "number" } }, "additionalProperties": false } } },
        { "type": "function", "function": { "name": "design_agent_layout", "description": "Snap existing text on the target page to an 8px rhythm.", "parameters": { "type": "object", "properties": {}, "additionalProperties": false } } },
        { "type": "function", "function": { "name": "design_agent_style", "description": "Recolor the target page frame.", "parameters": { "type": "object", "properties": { "fill": { "type": "string" } }, "additionalProperties": false } } },
        { "type": "function", "function": { "name": "design_agent_critique", "description": "Comment on the target page text without writing.", "parameters": { "type": "object", "properties": {}, "additionalProperties": false } } }
    ]))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn views_hide_secrets_and_ccswitch_url_matches_the_documented_port() {
        let mut set = ProviderSet::from_env();
        set.upsert(Provider {
            id: "plan".into(),
            name: "Plan".into(),
            kind: ProviderKind::TokenPlan,
            base_url: "https://plan.example.test/v1".into(),
            secret: "super-secret-token".into(),
            secrets: vec!["super-secret-token".into(), "backup-secret-token".into()],
            model: "plan-model".into(),
            wire: Wire::OpenaiChat,
            ..Provider::default()
        })
        .unwrap();
        let json = serde_json::to_string(&set.views()).unwrap();
        assert!(!json.contains("super-secret-token"));
        assert!(!json.contains("backup-secret-token"));
        assert!(json.contains("\"has_secret\":true"));
        assert!(json.contains("\"key_count\":2"));
        assert_eq!(
            chat_url("http://127.0.0.1:15721/v1"),
            "http://127.0.0.1:15721/v1/chat/completions"
        );
        assert_eq!(
            chat_url("https://api.example.test"),
            "https://api.example.test/v1/chat/completions"
        );
        assert_eq!(
            chat_url("https://open.bigmodel.cn/api/paas/v4"),
            "https://open.bigmodel.cn/api/paas/v4/chat/completions"
        );
        assert_eq!(
            chat_url("https://ark.cn-beijing.volces.com/api/v3"),
            "https://ark.cn-beijing.volces.com/api/v3/chat/completions"
        );
        assert_eq!(
            chat_url("https://generativelanguage.googleapis.com/v1beta/openai"),
            "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions"
        );
        assert_eq!(
            responses_url("https://api.openai.com/v1", false),
            "https://api.openai.com/v1/responses"
        );
        assert_eq!(
            anthropic_url("https://api.anthropic.com"),
            "https://api.anthropic.com/v1/messages"
        );
        assert_eq!(
            gemini_url(
                "https://generativelanguage.googleapis.com/v1beta",
                "gemini-2.5-pro",
                true,
                false
            ),
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse"
        );
        assert_eq!(startup_active(&set.items), "local");
        let (mode, label) = availability(&ProviderSet {
            items: vec![super::local_provider()],
            active: "local".into(),
        });
        assert_eq!(mode, "local");
        assert_eq!(label, "本机模式");
        let local = super::local_provider();
        assert!(local.secret.is_empty());
        assert_eq!(local.name, "本机模式");
        set.items.insert(
            1,
            Provider {
                id: "grok".into(),
                name: "Grok".into(),
                kind: ProviderKind::Api,
                base_url: "https://grok.example/v1".into(),
                secret: "g".into(),
                model: "grok-4".into(),
                wire: Wire::OpenaiChat,
                ..Provider::default()
            },
        );
        assert_eq!(startup_active(&set.items), "grok");
        let configured = ProviderSet {
            items: set.items.clone(),
            active: "grok".into(),
        };
        assert_eq!(availability(&configured).0, "configured");
    }

    #[test]
    fn parse_model_list_supports_openai_anthropic_ollama_and_gemini() {
        let openai = parse_model_list(
            &json!({ "object": "list", "data": [{ "id": "gpt-5", "owned_by": "openai" }, { "id": "gpt-4.1" }] }),
        );
        assert_eq!(openai.len(), 2);
        assert_eq!(openai[0].id, "gpt-4.1");
        let ollama = parse_model_list(
            &json!({ "models": [{ "name": "qwen2.5:14b" }, { "name": "models/gemini-2.5-pro" }] }),
        );
        assert_eq!(ollama[0].id, "gemini-2.5-pro");
        assert_eq!(ollama[1].id, "qwen2.5:14b");
    }

    #[tokio::test]
    async fn reads_a_real_ccswitch_shaped_database_without_returning_the_key() {
        let dir = std::env::temp_dir().join(format!("ccswitch-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let db = dir.join("cc-switch.db");
        let sql = r#"CREATE TABLE providers (id TEXT NOT NULL, app_type TEXT NOT NULL, name TEXT NOT NULL, settings_config TEXT NOT NULL, is_current BOOLEAN NOT NULL DEFAULT 0, PRIMARY KEY (id, app_type));
INSERT INTO providers VALUES ('grok-plan','codex','Grok plan','{"api_key":"do-not-leak"}',1);
CREATE TABLE proxy_config (app_type TEXT PRIMARY KEY, listen_address TEXT NOT NULL, listen_port INTEGER NOT NULL, enabled INTEGER NOT NULL, proxy_enabled INTEGER NOT NULL);
INSERT INTO proxy_config VALUES ('codex','127.0.0.1',15721,1,1);"#;
        crate::ccswitch::write_test_db(&db, sql).await;
        let snapshot = crate::ccswitch::load_catalog(&db).await.snapshot();
        assert_eq!(snapshot.providers[0].name, "Grok plan");
        assert!(snapshot.providers[0].current);
        let dumped = serde_json::to_string(&snapshot).unwrap();
        assert!(!dumped.contains("do-not-leak"));
        assert!(snapshot.present);
        fs::remove_dir_all(dir).ok();
    }

    fn local_provider() -> Provider {
        Provider {
            id: "local".into(),
            name: "local".into(),
            kind: ProviderKind::Local,
            model: "grok-local".into(),
            ..Provider::default()
        }
    }

    fn saved(id: &str, kind: ProviderKind) -> Provider {
        Provider {
            id: id.into(),
            name: id.into(),
            kind,
            base_url: format!("http://127.0.0.1:9/{id}/v1"),
            secret: format!("synthetic-{id}-key"),
            model: format!("{id}-model"),
            wire: Wire::OpenaiChat,
            ..Provider::default()
        }
    }

    #[test]
    fn remove_reports_the_connection_the_next_turn_uses() {
        let mut set = ProviderSet {
            items: vec![local_provider()],
            active: "local".into(),
        };
        set.upsert(saved("qa-a", ProviderKind::Api)).unwrap();
        set.upsert(saved("qa-deleted", ProviderKind::TokenPlan))
            .unwrap();
        set.activate("qa-a").unwrap();
        assert_eq!(set.remove("qa-deleted").unwrap(), "qa-a");
        assert_eq!(set.active, "qa-a");
        assert!(set.items.iter().all(|item| item.id != "qa-deleted"));
        assert!(
            !serde_json::to_string(&set.views())
                .unwrap()
                .contains("synthetic-qa-deleted-key")
        );
        assert!(set.remove("qa-deleted").is_err());
        assert_eq!(set.active, "qa-a");
        assert!(set.remove("local").is_err());
        assert!(set.items.iter().any(|item| item.id == "local"));
        assert_eq!(set.remove("qa-a").unwrap(), "local");
        assert_eq!(set.active, "local");
        assert!(
            set.views()
                .iter()
                .any(|item| item.id == "local" && item.active)
        );
        assert!(set.views().iter().all(|item| item.id != "qa-a"));
    }

    #[tokio::test]
    async fn probe_detects_available_wires_and_fetches_models() {
        let app = axum::Router::new()
            .route(
                "/v1/chat/completions",
                axum::routing::post(|| async {
                    axum::Json(json!({"choices":[{"message":{"content":"ok"}}]}))
                }),
            )
            .route(
                "/v1/models",
                axum::routing::get(|| async {
                    axum::Json(json!({"data":[{"id":"demo-model-a"},{"id":"demo-model-b"}]}))
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let http = reqwest::Client::new();
        let res = probe_endpoint(
            &http,
            &ProbeRequest {
                provider_id: None,
                preset_id: None,
                base_url: Some(format!("http://{addr}/v1")),
                secret: Some("sk-test".into()),
                wire: None,
                model: Some("demo-model-a".into()),
                full_url: false,
            },
            None,
        )
        .await;
        assert!(res.ok, "{}", res.detail);
        assert_eq!(res.recommended_wire, Some(Wire::OpenaiChat));
        assert_eq!(res.models.len(), 2);
        assert_eq!(res.models[0].id, "demo-model-a");
    }

    #[test]
    fn upsert_with_clear_secret_clears_single_and_pooled_secrets_immediately() {
        let mut set = ProviderSet {
            items: vec![local_provider()],
            active: "local".into(),
        };
        set.upsert(Provider {
            id: "api-demo".into(),
            name: "Demo".into(),
            kind: ProviderKind::Api,
            base_url: "https://api.demo.test/v1".into(),
            secret: "sk-demo-primary".into(),
            secrets: vec!["sk-demo-primary".into(), "sk-demo-backup".into()],
            model: "demo-v1".into(),
            models: vec!["demo-v1".into(), "demo-v2".into()],
            wire: Wire::OpenaiChat,
            ..Provider::default()
        })
        .unwrap();
        let before = set
            .views()
            .into_iter()
            .find(|p| p.id == "api-demo")
            .unwrap();
        assert!(before.has_secret);
        assert_eq!(before.key_count, 2);

        // Same-origin edit without clear_secret preserves both keys.
        set.upsert_with_clear_secret(
            Provider {
                id: "api-demo".into(),
                name: "Demo".into(),
                kind: ProviderKind::Api,
                base_url: "https://api.demo.test/v1".into(),
                secret: String::new(),
                model: "demo-v2".into(),
                wire: Wire::OpenaiChat,
                ..Provider::default()
            },
            false,
        )
        .unwrap();
        let preserved = set
            .views()
            .into_iter()
            .find(|p| p.id == "api-demo")
            .unwrap();
        assert!(preserved.has_secret);
        assert_eq!(preserved.key_count, 2);
        assert_eq!(preserved.models, vec!["demo-v1", "demo-v2"]);

        // Explicit clear_secret clears both secret and secrets immediately while keeping cached models.
        set.upsert_with_clear_secret(
            Provider {
                id: "api-demo".into(),
                name: "Demo".into(),
                kind: ProviderKind::Api,
                base_url: "https://api.demo.test/v1".into(),
                secret: String::new(),
                model: "demo-v2".into(),
                wire: Wire::OpenaiChat,
                ..Provider::default()
            },
            true,
        )
        .unwrap();
        let cleared = set
            .views()
            .into_iter()
            .find(|p| p.id == "api-demo")
            .unwrap();
        assert!(!cleared.has_secret);
        assert_eq!(cleared.key_count, 0);
        assert_eq!(cleared.models, vec!["demo-v1", "demo-v2"]);
        let raw = set.get("api-demo").unwrap();
        assert!(!raw.has_any_secret());
        assert_eq!(raw.secret, "");
        assert!(raw.secrets.is_empty());
    }
}
