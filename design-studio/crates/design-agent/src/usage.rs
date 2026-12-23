//! Local Usage & Cost Ledger for the Figma AI Design Assistant.
//!
//! Adapted from Cookieboty/nomi-ai (`UsagePanel` & `UsageSink`, MIT License,
//! Copyright (c) 2026 Cookieboty and contributors): tracks per-call tokens,
//! prompt cache read/write hits, estimated USD cost, Coding Plan savings, and
//! per-provider / per-model breakdowns purely locally.

use std::collections::HashMap;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::providers::Wire;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageCallRecord {
    pub id: String,
    pub at_ms: u64,
    pub provider_id: String,
    pub provider_name: String,
    pub model: String,
    pub wire: Wire,
    #[serde(default)]
    pub coding_plan: bool,
    pub input_tokens: u64,
    pub output_tokens: u64,
    #[serde(default)]
    pub cache_read_tokens: u64,
    #[serde(default)]
    pub cache_write_tokens: u64,
    pub total_tokens: u64,
    pub estimated_cost_usd: f64,
    pub duration_ms: u64,
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fallback_from: Option<String>,
    #[serde(default)]
    pub redacted_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageBucket {
    pub key: String,
    pub label: String,
    pub coding_plan: bool,
    pub calls: u64,
    pub ok_calls: u64,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub total_tokens: u64,
    pub estimated_cost_usd: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageSummary {
    pub total_calls: u64,
    pub ok_calls: u64,
    pub failed_calls: u64,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_write_tokens: u64,
    pub total_tokens: u64,
    pub cache_hit_rate: f64,
    pub estimated_cost_usd: f64,
    pub coding_plan_calls: u64,
    pub coding_plan_tokens: u64,
    pub redacted_total: usize,
    pub by_provider: Vec<UsageBucket>,
    pub by_model: Vec<UsageBucket>,
    pub recent_calls: Vec<UsageCallRecord>,
}

const MAX_RECORDS: usize = 500;

#[derive(Debug, Clone, Default)]
pub struct UsageLedger {
    records: Vec<UsageCallRecord>,
}

impl UsageLedger {
    pub fn record(&mut self, entry: UsageCallRecord) {
        self.records.push(entry);
        if self.records.len() > MAX_RECORDS {
            let drain = self.records.len() - MAX_RECORDS;
            self.records.drain(0..drain);
        }
    }

    pub fn hydrate(&mut self, entries: Vec<UsageCallRecord>) {
        self.records = entries;
        if self.records.len() > MAX_RECORDS {
            let drain = self.records.len() - MAX_RECORDS;
            self.records.drain(0..drain);
        }
    }

    pub fn all_records(&self) -> &[UsageCallRecord] {
        &self.records
    }

    pub fn clear(&mut self) {
        self.records.clear();
    }

    /// Total tokens and estimated USD spent by one provider id.
    pub fn provider_totals(&self, provider_id: &str) -> (u64, f64) {
        let mut tokens = 0u64;
        let mut usd = 0.0f64;
        for r in &self.records {
            if r.provider_id == provider_id {
                tokens = tokens.saturating_add(r.total_tokens);
                usd += r.estimated_cost_usd;
            }
        }
        (tokens, usd)
    }

    pub fn summary(&self) -> UsageSummary {
        let mut total_calls = 0u64;
        let mut ok_calls = 0u64;
        let mut failed_calls = 0u64;
        let mut input_tokens = 0u64;
        let mut output_tokens = 0u64;
        let mut cache_read_tokens = 0u64;
        let mut cache_write_tokens = 0u64;
        let mut total_tokens = 0u64;
        let mut estimated_cost_usd = 0.0f64;
        let mut coding_plan_calls = 0u64;
        let mut coding_plan_tokens = 0u64;
        let mut redacted_total = 0usize;

        let mut provider_map: HashMap<String, UsageBucket> = HashMap::new();
        let mut model_map: HashMap<String, UsageBucket> = HashMap::new();

        for r in &self.records {
            total_calls += 1;
            if r.ok {
                ok_calls += 1;
            } else {
                failed_calls += 1;
            }
            input_tokens += r.input_tokens;
            output_tokens += r.output_tokens;
            cache_read_tokens += r.cache_read_tokens;
            cache_write_tokens += r.cache_write_tokens;
            total_tokens += r.total_tokens;
            estimated_cost_usd += r.estimated_cost_usd;
            redacted_total += r.redacted_count;
            if r.coding_plan {
                coding_plan_calls += 1;
                coding_plan_tokens += r.total_tokens;
            }

            let pb = provider_map
                .entry(r.provider_id.clone())
                .or_insert_with(|| UsageBucket {
                    key: r.provider_id.clone(),
                    label: r.provider_name.clone(),
                    coding_plan: r.coding_plan,
                    calls: 0,
                    ok_calls: 0,
                    input_tokens: 0,
                    output_tokens: 0,
                    cache_read_tokens: 0,
                    total_tokens: 0,
                    estimated_cost_usd: 0.0,
                });
            pb.calls += 1;
            if r.ok {
                pb.ok_calls += 1;
            }
            pb.input_tokens += r.input_tokens;
            pb.output_tokens += r.output_tokens;
            pb.cache_read_tokens += r.cache_read_tokens;
            pb.total_tokens += r.total_tokens;
            pb.estimated_cost_usd += r.estimated_cost_usd;

            let mb = model_map
                .entry(r.model.clone())
                .or_insert_with(|| UsageBucket {
                    key: r.model.clone(),
                    label: r.model.clone(),
                    coding_plan: r.coding_plan,
                    calls: 0,
                    ok_calls: 0,
                    input_tokens: 0,
                    output_tokens: 0,
                    cache_read_tokens: 0,
                    total_tokens: 0,
                    estimated_cost_usd: 0.0,
                });
            mb.calls += 1;
            if r.ok {
                mb.ok_calls += 1;
            }
            mb.input_tokens += r.input_tokens;
            mb.output_tokens += r.output_tokens;
            mb.cache_read_tokens += r.cache_read_tokens;
            mb.total_tokens += r.total_tokens;
            mb.estimated_cost_usd += r.estimated_cost_usd;
        }

        let mut by_provider: Vec<UsageBucket> = provider_map.into_values().collect();
        by_provider.sort_by(|a, b| b.total_tokens.cmp(&a.total_tokens));
        let mut by_model: Vec<UsageBucket> = model_map.into_values().collect();
        by_model.sort_by(|a, b| b.total_tokens.cmp(&a.total_tokens));

        let cache_denom = input_tokens.max(1) as f64;
        let cache_hit_rate = if input_tokens == 0 {
            0.0
        } else {
            (cache_read_tokens as f64 / cache_denom).min(1.0)
        };

        let recent_calls = self.records.iter().rev().take(30).cloned().collect();

        UsageSummary {
            total_calls,
            ok_calls,
            failed_calls,
            input_tokens,
            output_tokens,
            cache_read_tokens,
            cache_write_tokens,
            total_tokens,
            cache_hit_rate,
            estimated_cost_usd: (estimated_cost_usd * 100_000.0).round() / 100_000.0,
            coding_plan_calls,
            coding_plan_tokens,
            redacted_total,
            by_provider,
            by_model,
            recent_calls,
        }
    }
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Estimates USD cost from token counts using reference per-1M pricing.
/// Local models (Ollama / LM Studio) and Coding Plans return `0.0` out-of-pocket cost.
pub fn estimate_cost_usd(
    model: &str,
    input: u64,
    output: u64,
    cache_read: u64,
    coding_plan: bool,
) -> f64 {
    if coding_plan {
        return 0.0;
    }
    let m = model.to_ascii_lowercase();
    // (input_per_1M, output_per_1M, cache_read_per_1M)
    let (in_p, out_p, cache_p) = if m.contains("claude-opus") {
        (15.0, 75.0, 1.5)
    } else if m.contains("claude-sonnet") {
        (3.0, 15.0, 0.3)
    } else if m.contains("claude-haiku") {
        (0.8, 4.0, 0.08)
    } else if m.contains("gpt-5") {
        (2.5, 10.0, 0.25)
    } else if m.contains("gpt-4.1-mini") || m.contains("o4-mini") {
        (0.4, 1.6, 0.1)
    } else if m.contains("gpt-4.1") || m.contains("gpt-4o") {
        (2.0, 8.0, 0.5)
    } else if m.contains("gemini-2.5-pro") {
        (1.25, 10.0, 0.31)
    } else if m.contains("gemini-2.5-flash") {
        (0.15, 0.6, 0.04)
    } else if m.contains("deepseek") {
        (0.28, 0.42, 0.07)
    } else if m.contains("kimi") {
        (0.6, 2.5, 0.15)
    } else if m.contains("glm") {
        (0.5, 2.0, 0.1)
    } else if m.contains("qwen") {
        (0.4, 1.2, 0.1)
    } else if m.contains("minimax") {
        (0.3, 1.2, 0.08)
    } else if m.contains("grok") {
        (3.0, 15.0, 0.75)
    } else {
        (0.5, 1.5, 0.1)
    };
    let uncached_in = input.saturating_sub(cache_read) as f64;
    let cost = (uncached_in * in_p + (cache_read as f64) * cache_p + (output as f64) * out_p)
        / 1_000_000.0;
    (cost * 100_000.0).round() / 100_000.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ledger_aggregates_tokens_cache_hit_rate_and_costs() {
        let mut ledger = UsageLedger::default();
        ledger.record(UsageCallRecord {
            id: "1".into(),
            at_ms: 1000,
            provider_id: "deepseek".into(),
            provider_name: "DeepSeek".into(),
            model: "deepseek-v4-pro".into(),
            wire: Wire::OpenaiChat,
            coding_plan: false,
            input_tokens: 10_000,
            output_tokens: 2_000,
            cache_read_tokens: 6_000,
            cache_write_tokens: 0,
            total_tokens: 12_000,
            estimated_cost_usd: estimate_cost_usd("deepseek-v4-pro", 10_000, 2_000, 6_000, false),
            duration_ms: 820,
            ok: true,
            error: None,
            fallback_from: None,
            redacted_count: 1,
        });
        ledger.record(UsageCallRecord {
            id: "2".into(),
            at_ms: 2000,
            provider_id: "zhipu-coding".into(),
            provider_name: "GLM Coding Plan".into(),
            model: "glm-5.3".into(),
            wire: Wire::Anthropic,
            coding_plan: true,
            input_tokens: 4_000,
            output_tokens: 1_000,
            cache_read_tokens: 0,
            cache_write_tokens: 0,
            total_tokens: 5_000,
            estimated_cost_usd: estimate_cost_usd("glm-5.3", 4_000, 1_000, 0, true),
            duration_ms: 510,
            ok: true,
            error: None,
            fallback_from: Some("DeepSeek".into()),
            redacted_count: 0,
        });
        let s = ledger.summary();
        assert_eq!(s.total_calls, 2);
        assert_eq!(s.total_tokens, 17_000);
        assert_eq!(s.coding_plan_calls, 1);
        assert_eq!(s.redacted_total, 1);
        assert!(s.cache_hit_rate > 0.42);
        assert!(s.estimated_cost_usd > 0.0);
        assert_eq!(s.by_provider.len(), 2);
    }
}
