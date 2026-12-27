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

use std::borrow::Cow;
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
            custom_secret_count: self
                .custom_secrets
                .iter()
                .filter(|s| !s.trim().is_empty())
                .count(),
            allowlist_count: self
                .allowlist
                .iter()
                .filter(|s| !s.trim().is_empty())
                .count(),
        }
    }

    pub fn action_for(&self, kind: &str) -> PrivacyAction {
        self.kind_actions
            .get(kind)
            .copied()
            .unwrap_or(PrivacyAction::Mask)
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

/// Returns true ONLY when `url` parses as a strict `http(s)` loopback URL
/// (`localhost`, `127.0.0.0/8`, `::1`, or IPv4-mapped loopback). Fails closed
/// (`false`) on parse errors, non-http(s) schemes, and deceptive `userinfo@`
/// prefixes such as `https://localhost:x@remote.example.test/v1`.
pub fn is_local_url(url: &str) -> bool {
    let Ok(parsed) = reqwest::Url::parse(url.trim()) else {
        return false;
    };
    if !matches!(parsed.scheme(), "http" | "https") {
        return false;
    }
    let Some(host) = parsed.host_str() else {
        return false;
    };
    if host.starts_with('[') && host.ends_with(']') {
        let inner = &host[1..host.len() - 1];
        return inner.parse::<std::net::Ipv6Addr>().is_ok_and(|v6| {
            v6.is_loopback() || v6.to_ipv4_mapped().is_some_and(|v4| v4.is_loopback())
        });
    }
    if let Ok(v4) = host.parse::<std::net::Ipv4Addr>() {
        return v4.is_loopback();
    }
    let lower = host.to_ascii_lowercase();
    lower == "localhost" || lower == "localhost."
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
    // Reject standard UUIDs (8-4-4-4-12 hex) and bare hex hashes
    let bytes = s.as_bytes();
    if bytes.len() == 36
        && bytes[8] == b'-'
        && bytes[13] == b'-'
        && bytes[18] == b'-'
        && bytes[23] == b'-'
        && bytes
            .iter()
            .enumerate()
            .all(|(i, b)| matches!(i, 8 | 13 | 18 | 23) || b.is_ascii_hexdigit())
    {
        return true;
    }
    bytes.len() >= 32 && bytes.iter().all(u8::is_ascii_hexdigit)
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

/// Cheap single-pass prefilter for every literal handled by `find_prefix_spans`.
/// Returns `true` only when a trigger may be present; false negatives are not
/// allowed, false positives just run the full scanner as before.
fn has_prefix_trigger(text: &str) -> bool {
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'-' => {
                if bytes[i..].starts_with(b"-----BEGIN ") {
                    return true;
                }
            }
            b's' => {
                if bytes[i..].starts_with(b"sk-") {
                    return true;
                }
            }
            b'x' => {
                if bytes[i..].starts_with(b"xai-")
                    || bytes[i..].starts_with(b"xoxb-")
                    || bytes[i..].starts_with(b"xoxp-")
                    || bytes[i..].starts_with(b"xoxa-")
                {
                    return true;
                }
            }
            b'g' => {
                if bytes[i..].starts_with(b"gsk_")
                    || bytes[i..].starts_with(b"ghp_")
                    || bytes[i..].starts_with(b"gho_")
                    || bytes[i..].starts_with(b"ghu_")
                    || bytes[i..].starts_with(b"ghs_")
                    || bytes[i..].starts_with(b"ghr_")
                    || bytes[i..].starts_with(b"github_pat_")
                    || bytes[i..].starts_with(b"glpat-")
                {
                    return true;
                }
            }
            b'h' => {
                if bytes[i..].starts_with(b"hf_")
                    || bytes[i..].starts_with(b"http://")
                    || bytes[i..].starts_with(b"https://")
                {
                    return true;
                }
            }
            b'A' => {
                if bytes[i..].starts_with(b"AIza")
                    || bytes[i..].starts_with(b"AKIA")
                    || bytes[i..].starts_with(b"ASIA")
                {
                    return true;
                }
            }
            b'e' => {
                if bytes[i..].starts_with(b"eyJ") {
                    return true;
                }
            }
            b'B' => {
                if bytes[i..].starts_with(b"Bearer ") {
                    return true;
                }
            }
            b'p' => {
                if bytes[i..].starts_with(b"postgres://")
                    || bytes[i..].starts_with(b"postgresql://")
                {
                    return true;
                }
            }
            b'm' => {
                if bytes[i..].starts_with(b"mysql://")
                    || bytes[i..].starts_with(b"mongodb://")
                    || bytes[i..].starts_with(b"mongodb+srv://")
                {
                    return true;
                }
            }
            b'r' => {
                if bytes[i..].starts_with(b"redis://") || bytes[i..].starts_with(b"rediss://") {
                    return true;
                }
            }
            _ => {}
        }
        i += 1;
    }
    false
}

fn find_prefix_spans(text: &str, spans: &mut Vec<Span>) {
    let bytes = text.as_bytes();
    // 1. PEM Private key blocks
    let mut cursor = 0;
    while cursor < text.len() {
        let Some(rel) = text[cursor..].find("-----BEGIN ") else {
            break;
        };
        let start = cursor + rel;
        if let Some(hdr_end) = text[start..].find("PRIVATE KEY-----") {
            let after_hdr = start + hdr_end + "PRIVATE KEY-----".len();
            if let Some(end_rel) = text[after_hdr..].find("-----END ") {
                let end_marker_start = after_hdr + end_rel;
                let after_end_prefix = end_marker_start + "-----END ".len();
                let end = text[after_end_prefix..]
                    .find("-----")
                    .map(|k| after_end_prefix + k + 5)
                    .unwrap_or_else(|| {
                        text.ceil_char_boundary(end_marker_start.saturating_add(32))
                    });
                spans.push(Span {
                    start,
                    end,
                    kind: "PRIVATE_KEY",
                });
                cursor = end;
                continue;
            }
        }
        cursor = start + "-----BEGIN ".len();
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
            if (prefix == "AKIA" || prefix == "ASIA")
                && (cand.len() != 20
                    || !cand[4..]
                        .bytes()
                        .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit()))
            {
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
        while end < bytes.len()
            && (is_token_char(bytes[end]) || matches!(bytes[end], b'+' | b'/' | b'='))
        {
            end += 1;
        }
        let cand = &text[tok_start..end];
        if cand.len() >= 18 && !cand.starts_with("{{") && !is_uuid_or_hex_id(cand) {
            spans.push(Span {
                start: tok_start,
                end,
                kind: "TOKEN",
            });
        }
        b_idx = end;
    }

    // 4. Connection string credentials `scheme://user:pass@host`
    for scheme in [
        "postgres://",
        "postgresql://",
        "mysql://",
        "mongodb://",
        "mongodb+srv://",
        "redis://",
        "rediss://",
    ] {
        let mut s_idx = 0;
        while let Some(rel) = text[s_idx..].find(scheme) {
            let start = s_idx + rel;
            let mut end = start + scheme.len();
            while end < bytes.len()
                && !bytes[end].is_ascii_whitespace()
                && !matches!(bytes[end], b'"' | b'\'' | b'`' | b')' | b'>')
            {
                end += 1;
            }
            let cand = &text[start..end];
            if cand.contains('@') && cand[scheme.len()..].contains(':') {
                spans.push(Span {
                    start,
                    end,
                    kind: "CONNECTION_STRING",
                });
            }
            s_idx = end;
        }
    }

    // 5. HTTP(S) URLs with embedded `user:pass@host` credentials or secret query parameters
    for scheme in ["https://", "http://"] {
        let mut u_idx = 0;
        while u_idx < text.len() {
            let Some(rel) = text[u_idx..].find(scheme) else {
                break;
            };
            let start = u_idx + rel;
            let mut end = start + scheme.len();
            while end < bytes.len()
                && !bytes[end].is_ascii_whitespace()
                && !matches!(
                    bytes[end],
                    b'"' | b'\'' | b'`' | b')' | b'>' | b']' | b'}' | b',' | b';'
                )
            {
                end += 1;
            }
            let cand = &text[start..end];
            if let Ok(parsed) = reqwest::Url::parse(cand) {
                if !parsed.username().is_empty() && parsed.password().is_some_and(|p| !p.is_empty())
                {
                    spans.push(Span {
                        start,
                        end,
                        kind: "CONNECTION_STRING",
                    });
                } else if let Some(q_rel) = cand.find('?') {
                    let q_end_rel = cand[q_rel + 1..]
                        .find('#')
                        .map(|h| q_rel + 1 + h)
                        .unwrap_or(cand.len());
                    let mut p = q_rel + 1;
                    while p < q_end_rel {
                        let seg_end = cand[p..q_end_rel]
                            .find('&')
                            .map(|a| p + a)
                            .unwrap_or(q_end_rel);
                        let seg = &cand[p..seg_end];
                        if let Some(eq) = seg.find('=') {
                            let key = seg[..eq].trim().to_ascii_lowercase();
                            let val_start = start + p + eq + 1;
                            let val_end = start + seg_end;
                            let val = &text[val_start..val_end];
                            if matches!(
                                key.as_str(),
                                "api_key"
                                    | "apikey"
                                    | "key"
                                    | "token"
                                    | "access_token"
                                    | "secret"
                                    | "auth_token"
                                    | "auth"
                                    | "password"
                                    | "passwd"
                            ) && val.len() >= 12
                                && !val.starts_with("{{")
                                && !is_uuid_or_hex_id(val)
                            {
                                spans.push(Span {
                                    start: val_start,
                                    end: val_end,
                                    kind: if matches!(key.as_str(), "password" | "passwd") {
                                        "PASSWORD"
                                    } else {
                                        "TOKEN"
                                    },
                                });
                            }
                        }
                        p = seg_end.saturating_add(1);
                    }
                }
            }
            u_idx = end;
        }
    }
}

fn find_entropy_spans(text: &str, spans: &mut Vec<Span>) {
    let bytes = text.as_bytes();
    let upper = text.to_ascii_uppercase();
    for marker in ["API_KEY", "SECRET", "TOKEN", "PASSWORD", "PASSWD"] {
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
            while pos < bytes.len()
                && !bytes[pos].is_ascii_whitespace()
                && !matches!(bytes[pos], b'"' | b'\'' | b',' | b';' | b'}' | b')')
            {
                pos += 1;
            }
            let cand = &text[val_start..pos];
            if cand.len() >= 12
                && !cand.starts_with("{{")
                && !is_uuid_or_hex_id(cand)
                && shannon_entropy(cand) >= 3.2
            {
                spans.push(Span {
                    start: val_start,
                    end: pos,
                    kind: if marker.contains("PASS") {
                        "PASSWORD"
                    } else {
                        "API_KEY"
                    },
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
    let out = mask_text_cow(text, cfg, known_secrets, salt);
    MaskOutcome {
        text: out.text.into_owned(),
        hits: out.hits,
        blocked_kinds: out.blocked_kinds,
        restore_map: out.restore_map,
    }
}

pub(crate) struct MaskedText<'a> {
    pub(crate) text: Cow<'a, str>,
    pub(crate) hits: Vec<PrivacyHit>,
    pub(crate) blocked_kinds: Vec<String>,
    pub(crate) restore_map: HashMap<String, String>,
}

pub(crate) fn mask_text_cow<'a>(
    text: &'a str,
    cfg: &PrivacyConfig,
    known_secrets: &[String],
    salt: u64,
) -> MaskedText<'a> {
    let unchanged = || MaskedText {
        text: Cow::Borrowed(text),
        hits: Vec::new(),
        blocked_kinds: Vec::new(),
        restore_map: HashMap::new(),
    };
    if !cfg.enabled || text.len() < 8 {
        return unchanged();
    }
    let allow: HashSet<&str> = cfg
        .allowlist
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect();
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
            spans.push(Span {
                start,
                end,
                kind: "CUSTOM",
            });
            idx = end;
        }
    }

    // L2: fixed-prefix rules
    if has_prefix_trigger(text) {
        find_prefix_spans(text, &mut spans);
    }

    // L3: optional strict context + entropy
    if cfg.strict_entropy {
        find_entropy_spans(text, &mut spans);
    }

    if spans.is_empty() {
        return unchanged();
    }

    // Sort by start ascending, longer spans first; deduplicate overlapping spans
    spans.sort_by(|a, b| a.start.cmp(&b.start).then(b.end.cmp(&a.end)));
    let mut merged: Vec<Span> = Vec::new();
    for sp in spans {
        if sp.start > sp.end || !text.is_char_boundary(sp.start) || !text.is_char_boundary(sp.end) {
            continue;
        }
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
        return unchanged();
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

    MaskedText {
        text: Cow::Owned(out),
        hits,
        blocked_kinds,
        restore_map,
    }
}

/// Outcome of masking an outbound `system` + `messages` payload.
#[derive(Debug, Clone, Default)]
pub struct MessagesPrivacyOutcome {
    pub redacted_count: usize,
    pub blocked_kinds: Vec<String>,
    pub restore_map: HashMap<String, String>,
}

/// Recursively masks string leaf values inside a JSON value (such as tool call arguments).
pub fn mask_json_value(
    value: &mut serde_json::Value,
    cfg: &PrivacyConfig,
    known_secrets: &[String],
    salt: u64,
    restore_map: &mut HashMap<String, String>,
    blocked_kinds: &mut Vec<String>,
) -> usize {
    match value {
        serde_json::Value::String(s) => {
            if s.len() < 8 {
                return 0;
            }
            let MaskedText {
                text,
                hits,
                blocked_kinds: kinds,
                restore_map: map,
            } = mask_text_cow(s, cfg, known_secrets, salt);
            if hits.is_empty() {
                return 0;
            }
            let count = hits.len();
            *s = text.into_owned();
            restore_map.extend(map);
            for k in kinds {
                if !blocked_kinds.contains(&k) {
                    blocked_kinds.push(k);
                }
            }
            count
        }
        serde_json::Value::Array(items) => items
            .iter_mut()
            .map(|item| mask_json_value(item, cfg, known_secrets, salt, restore_map, blocked_kinds))
            .sum(),
        serde_json::Value::Object(map) => map
            .values_mut()
            .map(|v| mask_json_value(v, cfg, known_secrets, salt, restore_map, blocked_kinds))
            .sum(),
        _ => 0,
    }
}

/// Recursively restores placeholders in all string leaves of a JSON value.
pub fn restore_json_value(value: &mut serde_json::Value, restore_map: &HashMap<String, String>) {
    if restore_map.is_empty() {
        return;
    }
    match value {
        serde_json::Value::String(s) => {
            if s.contains("{{") {
                *s = restore_full(s, restore_map);
            }
        }
        serde_json::Value::Array(items) => {
            for item in items {
                restore_json_value(item, restore_map);
            }
        }
        serde_json::Value::Object(map) => {
            for v in map.values_mut() {
                restore_json_value(v, restore_map);
            }
        }
        _ => {}
    }
}

fn mask_content_value(
    value: &mut serde_json::Value,
    cfg: &PrivacyConfig,
    known_secrets: &[String],
    salt: u64,
    restore_map: &mut HashMap<String, String>,
    blocked_kinds: &mut Vec<String>,
) -> usize {
    match value {
        serde_json::Value::String(_) => {
            mask_json_value(value, cfg, known_secrets, salt, restore_map, blocked_kinds)
        }
        serde_json::Value::Array(blocks) => blocks
            .iter_mut()
            .map(|block| {
                mask_content_value(block, cfg, known_secrets, salt, restore_map, blocked_kinds)
            })
            .sum(),
        serde_json::Value::Object(map) => {
            let mut count = 0;
            for (k, v) in map.iter_mut() {
                // Skip structural block metadata keys so roles/ids/types stay intact.
                if matches!(
                    k.as_str(),
                    "type" | "id" | "tool_use_id" | "tool_call_id" | "name" | "role"
                ) {
                    continue;
                }
                count += mask_json_value(v, cfg, known_secrets, salt, restore_map, blocked_kinds);
            }
            count
        }
        _ => 0,
    }
}

/// Applies outbound privacy masking/blocking uniformly to a system prompt and
/// OpenAI/Anthropic message array (used by `/v1/turn` remote calls).
pub fn apply_privacy_to_messages(
    system: &mut String,
    messages: &mut [serde_json::Value],
    cfg: &PrivacyConfig,
    known_secrets: &[String],
    salt: u64,
) -> MessagesPrivacyOutcome {
    let mut outcome = MessagesPrivacyOutcome::default();
    if !cfg.enabled {
        return outcome;
    }
    if system.len() >= 8 {
        let MaskedText {
            text,
            hits,
            blocked_kinds: kinds,
            restore_map: map,
        } = mask_text_cow(system, cfg, known_secrets, salt);
        if !hits.is_empty() {
            *system = text.into_owned();
            outcome.redacted_count += hits.len();
            outcome.restore_map.extend(map);
            for k in kinds {
                if !outcome.blocked_kinds.contains(&k) {
                    outcome.blocked_kinds.push(k);
                }
            }
        }
    }
    for msg in messages {
        let Some(obj) = msg.as_object_mut() else {
            continue;
        };
        if let Some(content) = obj.get_mut("content") {
            outcome.redacted_count += mask_content_value(
                content,
                cfg,
                known_secrets,
                salt,
                &mut outcome.restore_map,
                &mut outcome.blocked_kinds,
            );
        }
        if let Some(tool_calls) = obj
            .get_mut("tool_calls")
            .and_then(serde_json::Value::as_array_mut)
        {
            for tc in tool_calls {
                if let Some(args) = tc.pointer_mut("/function/arguments") {
                    outcome.redacted_count += mask_json_value(
                        args,
                        cfg,
                        known_secrets,
                        salt,
                        &mut outcome.restore_map,
                        &mut outcome.blocked_kinds,
                    );
                }
            }
        }
    }
    outcome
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
        Self {
            map,
            carry: String::new(),
            max_placeholder_len,
        }
    }

    pub fn push(&mut self, delta: &str) -> String {
        if self.map.is_empty() {
            return delta.to_string();
        }
        if self.carry.is_empty() && !delta.contains("{{") && !delta.ends_with('{') {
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

    /// Owned-delta equivalent of `push` for the streaming hot path: clean
    /// deltas pass through without an extra allocation or scan.
    pub(crate) fn push_owned(&mut self, delta: String) -> String {
        if self.map.is_empty() {
            return delta;
        }
        if self.carry.is_empty() && !delta.contains("{{") && !delta.ends_with('{') {
            return delta;
        }
        self.push(&delta)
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
        assert!(
            r1.text.contains("550e8400-e29b-41d4-a716-446655440000"),
            "UUID must never be redacted"
        );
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
        assert_eq!(
            rebuilt,
            "你的密钥是 sk-ant-api03-secretvalue1234567890，请检查权限。"
        );
    }

    #[test]
    fn block_action_halts_request_and_localhost_is_recognized() {
        let mut cfg = PrivacyConfig::default();
        cfg.kind_actions
            .insert("API_KEY".into(), PrivacyAction::Block);
        let out = mask_text("key sk-proj-abcdefghijklmnopqrstuvwx", &cfg, &[], 99);
        assert_eq!(out.blocked_kinds, vec!["API_KEY"]);
        assert!(is_local_url("http://localhost:11434/v1"));
        assert!(is_local_url("http://127.0.0.1:1234/v1"));
        assert!(is_local_url("http://[::1]:11434/v1"));
        assert!(is_local_url("http://[::ffff:127.0.0.1]:1234/v1"));
        assert!(!is_local_url("https://api.openai.com/v1"));
        // #2632: userinfo@, deceptive subdomains, non-loopback, and invalid URLs must fail closed.
        assert!(!is_local_url("https://localhost:x@remote.example.test/v1"));
        assert!(!is_local_url("https://127.0.0.1:80@remote.example.test/v1"));
        assert!(!is_local_url("https://localhost.evil.test/v1"));
        assert!(!is_local_url("http://0.0.0.0:11434/v1"));
        assert!(!is_local_url("http://evil.local/v1"));
        assert!(!is_local_url("not-a-valid-url"));
    }

    #[test]
    fn issue_2633_unclosed_pem_with_multibyte_utf8_never_panics() {
        let cfg = PrivacyConfig::default();
        let exact_repro = "-----BEGIN PRIVATE KEY-----x-----END 中文测试中文测试中文测试中文测试";
        let out = mask_text(exact_repro, &cfg, &[], 7);
        assert_eq!(out.hits.len(), 1);
        assert_eq!(out.hits[0].kind, "PRIVATE_KEY");
        assert!(out.text.contains("{{PRIVATE_KEY_"), "{}", out.text);

        // Also test 4-byte emoji characters right across the +32 boundary
        let emoji_repro = "-----BEGIN RSA PRIVATE KEY-----abc-----END 🔥🔥🔥🔥测试结束🎉🎉🎉🎉";
        let out2 = mask_text(emoji_repro, &cfg, &[], 7);
        assert_eq!(out2.hits.len(), 1);
        assert_eq!(out2.hits[0].kind, "PRIVATE_KEY");
    }

    #[test]
    fn masks_http_userinfo_and_query_token_secrets() {
        let cfg = PrivacyConfig::default();
        let text = "url1 https://admin:supersecretpass99@remote.example.test/v1 and url2 https://api.example.test/v1/models?api_key=live_secret_token_987654321&limit=10";
        let out = mask_text(text, &cfg, &[], 11);
        assert!(!out.text.contains("supersecretpass99"), "{}", out.text);
        assert!(
            !out.text.contains("live_secret_token_987654321"),
            "{}",
            out.text
        );
        assert!(out.text.contains("&limit=10"), "{}", out.text);
        assert_eq!(restore_full(&out.text, &out.restore_map), text);
    }

    #[test]
    fn prefix_prefilter_covers_every_scanner_trigger_without_clean_regressions() {
        let cfg = PrivacyConfig::default();
        let clean = "这是一个没有凭据的大段设计上下文，用来验证干净文本不会被改写。".repeat(64);
        let clean_out = mask_text(&clean, &cfg, &[], 7);
        assert_eq!(clean_out.text, clean);
        assert!(clean_out.hits.is_empty());
        assert!(!has_prefix_trigger(&clean));

        let samples = [
            ("sk-ant-api03-abcdefghijklmnopqrstuvwxyz", "API_KEY"),
            ("sk-proj-abcdefghijklmnopqrstuvwxyz", "API_KEY"),
            ("sk-or-abcdefghijklmnopqrstuvwxyz", "API_KEY"),
            ("xai-abcdefghijklmnopqrstuvwxyz", "API_KEY"),
            ("gsk_abcdefghijklmnopqrstuvwxyz", "API_KEY"),
            ("hf_abcdefghijklmnopqrstuvwxyz", "TOKEN"),
            ("ghp_abcdefghijklmnopqrstuvwxyz", "TOKEN"),
            ("gho_abcdefghijklmnopqrstuvwxyz", "TOKEN"),
            ("ghu_abcdefghijklmnopqrstuvwxyz", "TOKEN"),
            ("ghs_abcdefghijklmnopqrstuvwxyz", "TOKEN"),
            ("ghr_abcdefghijklmnopqrstuvwxyz", "TOKEN"),
            ("github_pat_abcdefghijklmnopqrstuvwxyz", "TOKEN"),
            ("glpat-abcdefghijklmnopqrstuvwxyz", "TOKEN"),
            ("xoxb-abcdefghijklmnopqrstuvwxyz", "TOKEN"),
            ("xoxp-abcdefghijklmnopqrstuvwxyz", "TOKEN"),
            ("xoxa-abcdefghijklmnopqrstuvwxyz", "TOKEN"),
            ("AIzaabcdefghijklmnopqrstuvwxyz012345", "API_KEY"),
            ("AKIAABCDEFGHIJKLMNOP", "API_KEY"),
            ("ASIAABCDEFGHIJKLMNOP", "API_KEY"),
            (
                "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signaturetoken123",
                "TOKEN",
            ),
            ("Bearer abcdefghijklmnopqrstuvwxyz", "TOKEN"),
            (
                "-----BEGIN PRIVATE KEY-----MIIB...-----END PRIVATE KEY-----",
                "PRIVATE_KEY",
            ),
            (
                "postgres://user:supersecretpass99@db.example.test/app",
                "CONNECTION_STRING",
            ),
            (
                "postgresql://user:supersecretpass99@db.example.test/app",
                "CONNECTION_STRING",
            ),
            (
                "mysql://user:supersecretpass99@db.example.test/app",
                "CONNECTION_STRING",
            ),
            (
                "mongodb://user:supersecretpass99@db.example.test/app",
                "CONNECTION_STRING",
            ),
            (
                "mongodb+srv://user:supersecretpass99@db.example.test/app",
                "CONNECTION_STRING",
            ),
            (
                "redis://user:supersecretpass99@cache.example.test/0",
                "CONNECTION_STRING",
            ),
            (
                "rediss://user:supersecretpass99@cache.example.test/0",
                "CONNECTION_STRING",
            ),
            (
                "http://user:supersecretpass99@example.test/v1",
                "CONNECTION_STRING",
            ),
            (
                "https://api.example.test/v1?api_key=live_secret_token_987654321",
                "TOKEN",
            ),
        ];
        for (sample, kind) in samples {
            assert!(has_prefix_trigger(sample), "prefilter missed {sample}");
            let out = mask_text(sample, &cfg, &[], 7);
            assert!(
                out.hits.iter().any(|hit| hit.kind == kind),
                "expected {kind} for {sample}, got {:?}",
                out.hits
            );
            assert!(!out.text.contains(sample) || kind == "CONNECTION_STRING");
        }
    }

    #[test]
    fn mask_json_value_redacts_nested_tool_arguments_and_restores_them() {
        let cfg = PrivacyConfig::default();
        let original = serde_json::json!({
            "params": {
                "title": "keep",
                "headers": ["Authorization: Bearer abcdefghijklmnopqrstuvwxyz"],
                "nested": { "secret": "sk-proj-abcdefghijklmnopqrstuvwxyz" }
            }
        });
        let mut value = original.clone();
        let mut restore_map = HashMap::new();
        let mut blocked = Vec::new();
        let hits = mask_json_value(&mut value, &cfg, &[], 9, &mut restore_map, &mut blocked);
        assert!(hits >= 2, "{hits}");
        assert!(blocked.is_empty());
        let masked = value.to_string();
        assert!(
            !masked.contains("sk-proj-abcdefghijklmnopqrstuvwxyz"),
            "{masked}"
        );
        assert!(!masked.contains("abcdefghijklmnopqrstuvwxyz"), "{masked}");
        restore_json_value(&mut value, &restore_map);
        assert_eq!(value, original);
    }

    #[test]
    fn issue_7954_uuid_exemption_requires_hex_digits_and_never_skips_secrets() {
        let cfg = PrivacyConfig::default();

        // 36-char API key whose hyphens collide with UUID offsets 8/13/18/23.
        let key_repro = "sk-proj1-ABCD-EFGH-IJKL-MNOPQRSTUVWX";
        assert!(!is_uuid_or_hex_id(key_repro));
        let key_out = mask_text(key_repro, &cfg, &[], 42);
        assert_eq!(key_out.hits.len(), 1, "{:?}", key_out.hits);
        assert_eq!(key_out.hits[0].kind, "API_KEY");
        assert!(!key_out.text.contains(key_repro), "{}", key_out.text);
        assert_eq!(restore_full(&key_out.text, &key_out.restore_map), key_repro);

        // 36-char Bearer token whose hyphens collide with UUID offsets 8/13/18/23.
        let bearer_repro = "Authorization: Bearer mysecret-PROD-AUTH-TOKN-XYZ987654321";
        assert!(!is_uuid_or_hex_id("mysecret-PROD-AUTH-TOKN-XYZ987654321"));
        let bearer_out = mask_text(bearer_repro, &cfg, &[], 42);
        assert_eq!(bearer_out.hits.len(), 1, "{:?}", bearer_out.hits);
        assert_eq!(bearer_out.hits[0].kind, "TOKEN");
        assert!(
            !bearer_out.text.contains("mysecret-PROD-AUTH-TOKN-XYZ987654321"),
            "{}",
            bearer_out.text
        );
        assert_eq!(
            restore_full(&bearer_out.text, &bearer_out.restore_map),
            bearer_repro
        );

        // URL query secret and strict-entropy assignment with UUID-offset hyphens must also redact.
        let query_repro = "https://api.example.test/v1?api_key=mysecret-PROD-AUTH-TOKN-XYZ987654321";
        let query_out = mask_text(query_repro, &cfg, &[], 42);
        assert_eq!(query_out.hits.len(), 1, "{:?}", query_out.hits);
        assert!(!query_out.text.contains("mysecret-PROD-AUTH-TOKN-XYZ987654321"));

        let mut strict_cfg = PrivacyConfig::default();
        strict_cfg.strict_entropy = true;
        let env_repro = "API_KEY=mysecret-PROD-AUTH-TOKN-XYZ987654321";
        let env_out = mask_text(env_repro, &strict_cfg, &[], 42);
        assert_eq!(env_out.hits.len(), 1, "{:?}", env_out.hits);
        assert!(!env_out.text.contains("mysecret-PROD-AUTH-TOKN-XYZ987654321"));

        // Negative controls: real lowercase/uppercase UUIDs and 32/64-char hex hashes stay unmasked.
        assert!(is_uuid_or_hex_id("550e8400-e29b-41d4-a716-446655440000"));
        assert!(is_uuid_or_hex_id("550E8400-E29B-41D4-A716-446655440000"));
        assert!(is_uuid_or_hex_id("0123456789abcdef0123456789abcdef"));
        assert!(!is_uuid_or_hex_id("1234-678-1234-1234-1234-123456789012"));
        let uuid_text = "id=550e8400-e29b-41d4-a716-446655440000";
        let uuid_out = mask_text(uuid_text, &strict_cfg, &[], 42);
        assert!(uuid_out.hits.is_empty());
        assert_eq!(uuid_out.text, uuid_text);

        let control_key = "sk-proj-ABCDEFGHIJKLMNOPQRSTUVWX1234";
        let control_out = mask_text(control_key, &cfg, &[], 42);
        assert_eq!(control_out.hits.len(), 1);
        assert_eq!(control_out.hits[0].kind, "API_KEY");
    }
}
