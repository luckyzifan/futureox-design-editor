//! Outbound secret privacy redaction & streaming return-path restoration.
//!
//! Adapted from Cookieboty/nomi-ai (`docs/design/secret-privacy.md` & `gateway/privacy`,
//! MIT License, Copyright (c) 2026 Cookieboty and contributors):
//! - Before sending to any non-local cloud provider, scans text for API keys,
//!   tokens, private key blocks, credentials in URLs, JWTs, and (optionally)
//!   high-entropy `*_SECRET`/`*_KEY`/`password` assignments.
//! - Replaces matched values with deterministic reversible placeholders
//!   `{{<KIND>_<tag8>}}` so prompt KV caching stays intact.
//! - On the return SSE stream, `StreamRestorer` restores placeholders back to
//!   original values even when split across consecutive delta chunks.
//! - Local/loopback upstreams (Ollama, LM Studio, 127.0.0.1) are skipped by default.

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum PrivacyAction {
    Mask,
    Warn,
    Block,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrivacyConfig {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub strict_entropy: bool,
    #[serde(default = "default_true")]
    pub restore_on_return: bool,
    #[serde(default = "default_true")]
    pub skip_localhost: bool,
    /// Per-kind actions (`API_KEY`, `PRIVATE_KEY`, `TOKEN`, `PASSWORD`, `CONNECTION_STRING`, `CUSTOM`).
    #[serde(default = "default_kind_actions")]
    pub kind_actions: HashMap<String, PrivacyAction>,
    /// User-registered custom secret values (kept in memory/disk only, never echoed back).
    #[serde(default)]
    pub custom_secrets: Vec<String>,
    /// Exact literal strings the user marked as "never redact".
    #[serde(default)]
    pub allowlist: Vec<String>,
}

fn default_true() -> bool {
    true
}

pub fn default_kind_actions() -> HashMap<String, PrivacyAction> {
    HashMap::from([
        ("API_KEY".into(), PrivacyAction::Mask),
        ("PRIVATE_KEY".into(), PrivacyAction::Mask),
        ("TOKEN".into(), PrivacyAction::Mask),
        ("PASSWORD".into(), PrivacyAction::Mask),
        ("CONNECTION_STRING".into(), PrivacyAction::Mask),
        ("CUSTOM".into(), PrivacyAction::Mask),
    ])
}

impl Default for PrivacyConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            strict_entropy: false,
            restore_on_return: true,
            skip_localhost: true,
            kind_actions: default_kind_actions(),
            custom_secrets: Vec::new(),
            allowlist: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrivacyConfigView {
    pub enabled: bool,
    pub strict_entropy: bool,
    pub restore_on_return: bool,
    pub skip_localhost: bool,
    pub kind_actions: HashMap<String, PrivacyAction>,
    pub custom_secret_count: usize,
    pub allowlist_count: usize,
}

impl PrivacyConfig {
    pub fn view(&self) -> PrivacyConfigView {
        PrivacyConfigView {
            enabled: self.enabled,
            strict_entropy: self.strict_entropy,
            restore_on_return: self.restore_on_return,
            skip_localhost: self.skip_localhost,
            kind_actions: self.kind_actions.clone(),
            custom_secret_count: self.custom_secrets.iter().filter(|s| !s.trim().is_empty()).count(),
            allowlist_count: self.allowlist.iter().filter(|s| !s.trim().is_empty()).count(),
        }
    }

    pub fn action_for(&self, kind: &str) -> PrivacyAction {
        self.kind_actions.get(kind).copied().unwrap_or(PrivacyAction::Mask)
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrivacyHit {
    pub kind: String,
    pub prefix: String,
    pub length: usize,
    pub placeholder: String,
    pub action: PrivacyAction,
}

#[derive(Debug, Clone, Default)]
pub struct MaskOutcome {
    pub text: String,
    pub hits: Vec<PrivacyHit>,
    pub blocked_kinds: Vec<String>,
    pub restore_map: HashMap<String, String>,
}

/// Returns true if a base URL stays on the local machine / LAN loopback.
pub fn is_local_url(url: &str) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    let rest = lower
        .strip_prefix("http://")
        .or_else(|| lower.strip_prefix("https://"))
        .unwrap_or(&lower);
    let host = rest.split('/').next().unwrap_or("");
    let host_only = if host.starts_with('[') {
        host.split(']').next().unwrap_or("").trim_start_matches('[')
    } else {
        host.split(':').next().unwrap_or("")
    };
    matches!(host_only, "localhost" | "127.0.0.1" | "::1" | "0.0.0.0") || host_only.ends_with(".local")
}

/// Deterministic salted base32 tag (8 lowercase chars) so identical secrets map to
/// identical placeholders across turns (preserving prompt KV prefix cache).
fn deterministic_tag(salt: u64, kind: &str, secret: &str) -> String {
    const ALPHABET: &[u8; 32] = b"abcdefghjkmnpqrstuvwxyz23456789a";
    let mut h1: u64 = 0xcbf2_9ce4_8422_2325 ^ salt;
    for b in kind.bytes().chain(std::iter::once(0)).chain(secret.bytes()) {
        h1 ^= b as u64;
        h1 = h1.wrapping_mul(0x0000_0100_0000_01b3);
    }
    let mut out = String::with_capacity(8);
    let mut v = h1;
    for _ in 0..8 {
        out.push(ALPHABET[(v & 31) as usize] as char);
        v >>= 5;
    }
    out
}

fn placeholder_for(salt: u64, kind: &str, secret: &str) -> String {
    let tag = deterministic_tag(salt, kind, secret);
    format!("{{{{{kind}_{tag}}}}}")
}

fn safe_prefix(secret: &str) -> String {
    let shown: String = secret.chars().take(4).collect();
    format!("{shown}…")
}

#[derive(Debug, Clone)]
struct Span {
    start: usize,
    end: usize,
    kind: &'static str,
}

fn is_token_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.')
}

fn is_boundary_before(bytes: &[u8], idx: usize) -> bool {
    idx == 0 || !is_token_char(bytes[idx - 1])
}

fn is_uuid_or_hex_id(s: &str) -> bool {
    // Reject standard UUIDs (8-4-4-4-12) and bare hex hashes
    if s.len() == 36
        && s.as_bytes()[8] == b'-'
        && s.as_bytes()[13] == b'-'
        && s.as_bytes()[18] == b'-'
        && s.as_bytes()[23] == b'-'
    {
        return true;
    }
    s.len() >= 32 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn shannon_entropy(s: &str) -> f64 {
    if s.is_empty() {
        return 0.0;
    }
    let mut counts = [0u32; 256];
    let bytes = s.as_bytes();
    for &b in bytes {
        counts[b as usize] += 1;
    }
    let len = bytes.len() as f64;
    let mut entropy = 0.0;
    for &c in &counts {
        if c > 0 {
            let p = c as f64 / len;
            entropy -= p * p.log2();
        }
    }
    entropy
}

fn find_prefix_spans(text: &str, spans: &mut Vec<Span>) {
    let bytes = text.as_bytes();
    // 1. PEM Private key blocks
    let mut cursor = 0;
    while let Some(rel) = text[cursor..].find("-----BEGIN ") {
        let start = cursor + rel;
        if let Some(hdr_end) = text[start..].find("PRIVATE KEY-----") {
            let after_hdr = start + hdr_end + "PRIVATE KEY-----".len();
            if let Some(end_rel) = text[after_hdr..].find("-----END ") {
                let end_marker_start = after_hdr + end_rel;
                let end = text[end_marker_start..]
                    .find("-----")
                    .and_then(|_| text[end_marker_start + 9..].find("-----").map(|k| end_marker_start + 9 + k + 5))
                    .unwrap_or((end_marker_start + 32).min(text.len()));
                spans.push(Span { start, end, kind: "PRIVATE_KEY" });
                cursor = end;
                continue;
            }
        }
        cursor = start + 11;
    }

    // 2. Fixed-prefix secret patterns (L2 low-false-positive prefixes)
    const PREFIX_RULES: &[(&str, &'static str, usize)] = &[
        ("sk-ant-", "API_KEY", 20),
        ("sk-proj-", "API_KEY", 20),
        ("sk-or-", "API_KEY", 20),
        ("sk-", "API_KEY", 20),
        ("xai-", "API_KEY", 20),
        ("gsk_", "API_KEY", 20),
        ("hf_", "TOKEN", 20),
        ("ghp_", "TOKEN", 20),
        ("gho_", "TOKEN", 20),
        ("ghu_", "TOKEN", 20),
        ("ghs_", "TOKEN", 20),
        ("ghr_", "TOKEN", 20),
        ("github_pat_", "TOKEN", 24),
        ("glpat-", "TOKEN", 18),
        ("xoxb-", "TOKEN", 20),
        ("xoxp-", "TOKEN", 20),
        ("xoxa-", "TOKEN", 20),
        ("AIza", "API_KEY", 30),
        ("AKIA", "API_KEY", 20),
        ("ASIA", "API_KEY", 20),
        ("eyJ", "TOKEN", 40),
    ];

    for &(prefix, kind, min_len) in PREFIX_RULES {
        let mut idx = 0;
        while let Some(rel) = text[idx..].find(prefix) {
            let start = idx + rel;
            idx = start + prefix.len();
            if !is_boundary_before(bytes, start) {
                continue;
            }
            let mut end = start + prefix.len();
            while end < bytes.len() && (is_token_char(bytes[end]) || bytes[end] == b'=') {
                end += 1;
            }
            let cand = &text[start..end];
            if cand.len() < min_len {
                continue;
            }
            if prefix == "eyJ" && cand.matches('.').count() < 2 {
                continue;
            }
            if (prefix == "AKIA" || prefix == "ASIA") && (cand.len() != 20 || !cand[4..].bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())) {
                continue;
            }
            if is_uuid_or_hex_id(cand) {
                continue;
            }
            spans.push(Span { start, end, kind });
            idx = end;
        }
    }

    // 3. Bearer <token>
    let mut b_idx = 0;
    while let Some(rel) = text[b_idx..].find("Bearer ") {
        let tok_start = b_idx + rel + 7;
        let mut end = tok_start;
        while end < bytes.len() && (is_token_char(bytes[end]) || matches!(bytes[end], b'+' | b'/' | b'=')) {
            end += 1;
        }
        let cand = &text[tok_start..end];
        if cand.len() >= 18 && !cand.starts_with("{{") && !is_uuid_or_hex_id(cand) {
            spans.push(Span { start: tok_start, end, kind: "TOKEN" });
        }
        b_idx = end;
    }

    // 4. Connection string credentials `scheme://user:pass@host`
    for scheme in ["postgres://", "postgresql://", "mysql://", "mongodb://", "mongodb+srv://", "redis://", "rediss://"] {
        let mut s_idx = 0;
        while let Some(rel) = text[s_idx..].find(scheme) {
            let start = s_idx + rel;
            let mut end = start + scheme.len();
            while end < bytes.len() && !bytes[end].is_ascii_whitespace() && !matches!(bytes[end], b'"' | b'\'' | b'`' | b')' | b'>') {
                end += 1;
            }
            let cand = &text[start..end];
            if cand.contains('@') && cand[scheme.len()..].contains(':') {
                spans.push(Span { start, end, kind: "CONNECTION_STRING" });
            }
            s_idx = end;
        }
    }
}

fn find_entropy_spans(text: &str, spans: &mut Vec<Span>) {
    let bytes = text.as_bytes();
    for marker in ["API_KEY", "SECRET", "TOKEN", "PASSWORD", "PASSWD"] {
        let upper = text.to_ascii_uppercase();
        let mut idx = 0;
        while let Some(rel) = upper[idx..].find(marker) {
            let after = idx + rel + marker.len();
            idx = after;
            let mut pos = after;
            // Skip optional quotes / whitespace then `=` or `:`
            while pos < bytes.len() && matches!(bytes[pos], b'"' | b'\'' | b' ' | b'\t') {
                pos += 1;
            }
            if pos >= bytes.len() || !matches!(bytes[pos], b'=' | b':') {
                continue;
            }
            pos += 1;
            while pos < bytes.len() && matches!(bytes[pos], b' ' | b'\t' | b'"' | b'\'') {
                pos += 1;
            }
            let val_start = pos;
            while pos < bytes.len() && !bytes[pos].is_ascii_whitespace() && !matches!(bytes[pos], b'"' | b'\'' | b',' | b';' | b'}' | b')') {
                pos += 1;
            }
            let cand = &text[val_start..pos];
            if cand.len() >= 12 && !cand.starts_with("{{") && !is_uuid_or_hex_id(cand) && shannon_entropy(cand) >= 3.2 {
                spans.push(Span {
                    start: val_start,
                    end: pos,
                    kind: if marker.contains("PASS") { "PASSWORD" } else { "API_KEY" },
                });
            }
        }
    }
}

/// Masks secrets inside `text` according to `cfg` plus runtime `known_secrets`.
pub fn mask_text(
    text: &str,
    cfg: &PrivacyConfig,
    known_secrets: &[String],
    salt: u64,
) -> MaskOutcome {
    if !cfg.enabled || text.len() < 8 {
        return MaskOutcome { text: text.to_string(), ..MaskOutcome::default() };
    }
    let allow: HashSet<&str> = cfg.allowlist.iter().map(|s| s.trim()).filter(|s| !s.is_empty()).collect();
    let mut spans: Vec<Span> = Vec::new();

    // L1: known provider secrets + user custom secrets
    for secret in known_secrets.iter().chain(cfg.custom_secrets.iter()) {
        let s = secret.trim();
        if s.len() < 8 || allow.contains(s) {
            continue;
        }
        let mut idx = 0;
        while let Some(rel) = text[idx..].find(s) {
            let start = idx + rel;
            let end = start + s.len();
            spans.push(Span { start, end, kind: "CUSTOM" });
            idx = end;
        }
    }

    // L2: fixed-prefix rules
    find_prefix_spans(text, &mut spans);

    // L3: optional strict context + entropy
    if cfg.strict_entropy {
        find_entropy_spans(text, &mut spans);
    }

    if spans.is_empty() {
        return MaskOutcome { text: text.to_string(), ..MaskOutcome::default() };
    }

    // Sort by start ascending, longer spans first; deduplicate overlapping spans
    spans.sort_by(|a, b| a.start.cmp(&b.start).then(b.end.cmp(&a.end)));
    let mut merged: Vec<Span> = Vec::new();
    for sp in spans {
        if let Some(last) = merged.last() {
            if sp.start < last.end {
                continue;
            }
        }
        let raw = &text[sp.start..sp.end];
        if allow.contains(raw) {
            continue;
        }
        merged.push(sp);
    }

    if merged.is_empty() {
        return MaskOutcome { text: text.to_string(), ..MaskOutcome::default() };
    }

    let mut out = String::with_capacity(text.len());
    let mut last_idx = 0;
    let mut hits = Vec::new();
    let mut blocked_kinds = Vec::new();
    let mut restore_map = HashMap::new();

    for sp in merged {
        out.push_str(&text[last_idx..sp.start]);
        let raw = &text[sp.start..sp.end];
        let action = cfg.action_for(sp.kind);
        let placeholder = placeholder_for(salt, sp.kind, raw);
        hits.push(PrivacyHit {
            kind: sp.kind.to_string(),
            prefix: safe_prefix(raw),
            length: raw.len(),
            placeholder: placeholder.clone(),
            action,
        });
        match action {
            PrivacyAction::Mask => {
                out.push_str(&placeholder);
                restore_map.insert(placeholder, raw.to_string());
            }
            PrivacyAction::Warn => {
                out.push_str(raw);
            }
            PrivacyAction::Block => {
                out.push_str(&placeholder);
                if !blocked_kinds.iter().any(|k| k == sp.kind) {
                    blocked_kinds.push(sp.kind.to_string());
                }
            }
        }
        last_idx = sp.end;
    }
    out.push_str(&text[last_idx..]);

    MaskOutcome { text: out, hits, blocked_kinds, restore_map }
}

/// Restores placeholders in complete strings (e.g. tool call JSON arguments).
pub fn restore_full(text: &str, restore_map: &HashMap<String, String>) -> String {
    if restore_map.is_empty() || !text.contains("{{") {
        return text.to_string();
    }
    let mut out = text.to_string();
    for (placeholder, secret) in restore_map {
        if out.contains(placeholder) {
            out = out.replace(placeholder, secret);
        }
    }
    out
}

/// Incremental SSE delta restorer that safely buffers partial `{{...` suffixes across chunks.
pub struct StreamRestorer {
    map: HashMap<String, String>,
    carry: String,
    max_placeholder_len: usize,
}

impl StreamRestorer {
    pub fn new(map: HashMap<String, String>) -> Self {
        let max_placeholder_len = map.keys().map(String::len).max().unwrap_or(0);
        Self { map, carry: String::new(), max_placeholder_len }
    }

    pub fn push(&mut self, delta: &str) -> String {
        if self.map.is_empty() {
            return delta.to_string();
        }
        self.carry.push_str(delta);
        for (placeholder, secret) in &self.map {
            if self.carry.contains(placeholder) {
                self.carry = self.carry.replace(placeholder, secret);
            }
        }
        // Check if tail ends with a possible incomplete `{{...` prefix
        if let Some(open) = self.carry.rfind("{{") {
            let tail = &self.carry[open..];
            if !tail.contains("}}") && tail.len() < self.max_placeholder_len {
                let emit = self.carry[..open].to_string();
                self.carry = tail.to_string();
                return emit;
            }
        }
        if self.carry.ends_with('{') {
            let split = self.carry.len() - 1;
            let emit = self.carry[..split].to_string();
            self.carry = "{".to_string();
            return emit;
        }
        std::mem::take(&mut self.carry)
    }

    pub fn flush(&mut self) -> String {
        if self.carry.is_empty() {
            return String::new();
        }
        let rest = std::mem::take(&mut self.carry);
        restore_full(&rest, &self.map)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn masks_fixed_prefixes_deterministically_and_restores_split_chunks() {
        let cfg = PrivacyConfig::default();
        let input = "请排查这个 key：sk-ant-api03-secretvalue1234567890 和 UUID 550e8400-e29b-41d4-a716-446655440000";
        let r1 = mask_text(input, &cfg, &[], 42);
        let r2 = mask_text(input, &cfg, &[], 42);
        assert_eq!(r1.text, r2.text);
        assert!(!r1.text.contains("sk-ant-api03-secretvalue1234567890"));
        assert!(r1.text.contains("550e8400-e29b-41d4-a716-446655440000"), "UUID must never be redacted");
        assert_eq!(r1.hits.len(), 1);
        assert_eq!(r1.hits[0].kind, "API_KEY");

        let placeholder = &r1.hits[0].placeholder;
        let reply = format!("你的密钥是 {placeholder}，请检查权限。");
        let mut restorer = StreamRestorer::new(r1.restore_map);
        let mut rebuilt = String::new();
        for ch in reply.as_bytes().chunks(3) {
            rebuilt.push_str(&restorer.push(&String::from_utf8_lossy(ch)));
        }
        rebuilt.push_str(&restorer.flush());
        assert_eq!(rebuilt, "你的密钥是 sk-ant-api03-secretvalue1234567890，请检查权限。");
    }

    #[test]
    fn block_action_halts_request_and_localhost_is_recognized() {
        let mut cfg = PrivacyConfig::default();
        cfg.kind_actions.insert("API_KEY".into(), PrivacyAction::Block);
        let out = mask_text("key sk-proj-abcdefghijklmnopqrstuvwx", &cfg, &[], 99);
        assert_eq!(out.blocked_kinds, vec!["API_KEY"]);
        assert!(is_local_url("http://localhost:11434/v1"));
        assert!(is_local_url("http://127.0.0.1:1234/v1"));
        assert!(!is_local_url("https://api.openai.com/v1"));
    }
}
