//! Gateway configuration, cross-provider automatic fallback chain, and cooldown tracker.
//!
//! Adapted from Cookieboty/nomi-ai (`gateway/route` & `gateway/cand`, MIT License,
//! Copyright (c) 2026 Cookieboty and contributors): when the primary provider fails
//! before emitting any tokens (rate limit, auth, 5xx, network error), automatically
//! cools it down and routes the request to the next configured provider.

use std::collections::HashMap;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::privacy::{PrivacyConfig, PrivacyConfigView};
use crate::providers::{Provider, ProviderKind, ProviderSet};

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderQuotaLimit {
    #[serde(default)]
    pub token_limit: u64,
    #[serde(default)]
    pub usd_limit: f64,
    #[serde(default)]
    pub window_label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayConfig {
    #[serde(default = "default_true")]
    pub auto_fallback: bool,
    /// Ordered list of provider IDs to try when the active provider fails before first byte.
    #[serde(default)]
    pub fallback_order: Vec<String>,
    /// Seconds to cool down a provider after a transport / 429 / 5xx failure.
    #[serde(default = "default_cooldown")]
    pub cooldown_secs: u64,
    /// Default UI permission mode (`"auto"` | `"ask"` | `"plan"`).
    #[serde(default = "default_permission")]
    pub default_permission_mode: String,
    /// Automatic streaming context compaction threshold (estimated tokens).
    #[serde(default = "default_compact_tokens")]
    pub auto_compact_tokens: u64,
    #[serde(default)]
    pub privacy: PrivacyConfig,
    /// Per-provider token/USD quota limits mirrored from the local settings
    /// store. Zero means unlimited.
    #[serde(default)]
    pub quotas: HashMap<String, ProviderQuotaLimit>,
}

fn default_true() -> bool {
    true
}
fn default_cooldown() -> u64 {
    60
}
fn default_permission() -> String {
    "auto".into()
}
fn default_compact_tokens() -> u64 {
    32_000
}

impl Default for GatewayConfig {
    fn default() -> Self {
        Self {
            auto_fallback: true,
            fallback_order: Vec::new(),
            cooldown_secs: default_cooldown(),
            default_permission_mode: default_permission(),
            auto_compact_tokens: default_compact_tokens(),
            privacy: PrivacyConfig::default(),
            quotas: HashMap::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CooldownInfo {
    pub provider_id: String,
    pub remaining_secs: u64,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GatewayConfigView {
    pub auto_fallback: bool,
    pub fallback_order: Vec<String>,
    pub cooldown_secs: u64,
    pub default_permission_mode: String,
    pub auto_compact_tokens: u64,
    pub privacy: PrivacyConfigView,
    pub cooldowns: Vec<CooldownInfo>,
    pub quotas: HashMap<String, ProviderQuotaLimit>,
}

#[derive(Debug, Clone, Default)]
pub struct CooldownTracker {
    entries: HashMap<String, (Instant, String)>,
}

impl CooldownTracker {
    pub fn mark(&mut self, provider_id: &str, secs: u64, reason: String) {
        if secs == 0 {
            return;
        }
        self.entries.insert(
            provider_id.to_string(),
            (Instant::now() + Duration::from_secs(secs), reason),
        );
    }

    pub fn clear(&mut self, provider_id: &str) {
        self.entries.remove(provider_id);
    }

    pub fn is_cooled(&self, provider_id: &str) -> bool {
        self.entries
            .get(provider_id)
            .is_some_and(|(until, _)| Instant::now() < *until)
    }

    pub fn active_list(&self) -> Vec<CooldownInfo> {
        let now = Instant::now();
        self.entries
            .iter()
            .filter_map(|(id, (until, reason))| {
                if *until > now {
                    Some(CooldownInfo {
                        provider_id: id.clone(),
                        remaining_secs: (*until - now).as_secs().max(1),
                        reason: reason.clone(),
                    })
                } else {
                    None
                }
            })
            .collect()
    }
}

/// Builds the ordered provider candidate list for a streaming request:
/// 1. Primary (requested or active provider)
/// 2. If `auto_fallback` is enabled, explicit `fallback_order` IDs that are configured & non-local
/// Cooled-down providers are pushed behind healthy ones so requests still try them if all else fails.
pub fn resolve_candidates(
    set: &ProviderSet,
    primary_id: Option<&str>,
    cfg: &GatewayConfig,
    cooldowns: &CooldownTracker,
) -> Vec<Provider> {
    let primary = primary_id
        .filter(|id| !id.trim().is_empty())
        .and_then(|id| set.get(id))
        .or_else(|| set.active());

    let Some(primary) = primary.cloned() else {
        return Vec::new();
    };

    if !cfg.auto_fallback || primary.kind == ProviderKind::Local {
        return vec![primary];
    }

    let mut ordered = vec![primary.clone()];
    for fb_id in &cfg.fallback_order {
        if ordered.iter().any(|p| p.id == *fb_id) {
            continue;
        }
        if let Some(p) = set.get(fb_id) {
            if p.kind != ProviderKind::Local && !p.base_url.trim().is_empty() {
                ordered.push(p.clone());
            }
        }
    }
    // When auto_fallback is enabled and no explicit chain was configured,
    // automatically append other configured remote providers as failover backups.
    if cfg.fallback_order.is_empty() {
        for p in &set.items {
            if ordered.iter().any(|x| x.id == p.id) {
                continue;
            }
            if p.kind != ProviderKind::Local && !p.base_for_wire(p.wire).trim().is_empty() {
                ordered.push(p.clone());
            }
        }
    }

    if ordered.len() <= 1 {
        return ordered;
    }

    // Partition healthy providers ahead of cooled-down ones while preserving relative priority
    let (healthy, cooled): (Vec<Provider>, Vec<Provider>) = ordered
        .into_iter()
        .partition(|p| !cooldowns.is_cooled(&p.id));
    let mut result = healthy;
    result.extend(cooled);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::providers::Wire;

    fn make_provider(id: &str) -> Provider {
        Provider {
            id: id.into(),
            name: id.into(),
            kind: ProviderKind::Api,
            base_url: format!("https://{id}.example.test/v1"),
            secret: "k".into(),
            model: "m".into(),
            wire: Wire::OpenaiChat,
            ..Provider::default()
        }
    }

    #[test]
    fn resolves_fallback_order_and_deprioritizes_cooled_providers() {
        let set = ProviderSet {
            items: vec![
                make_provider("primary"),
                make_provider("backup1"),
                make_provider("backup2"),
            ],
            active: "primary".into(),
        };
        let cfg = GatewayConfig {
            auto_fallback: true,
            fallback_order: vec!["backup1".into(), "backup2".into()],
            ..GatewayConfig::default()
        };
        let mut cd = CooldownTracker::default();
        let list = resolve_candidates(&set, None, &cfg, &cd);
        assert_eq!(
            list.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
            vec!["primary", "backup1", "backup2"]
        );

        cd.mark("primary", 60, "HTTP 429".into());
        let list2 = resolve_candidates(&set, None, &cfg, &cd);
        assert_eq!(
            list2.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
            vec!["backup1", "backup2", "primary"]
        );

        // Empty fallback_order with auto_fallback=true still discovers other configured remote providers
        let auto_cfg = GatewayConfig::default();
        let list3 = resolve_candidates(&set, None, &auto_cfg, &CooldownTracker::default());
        assert_eq!(
            list3.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
            vec!["primary", "backup1", "backup2"]
        );
    }
}
