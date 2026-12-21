//! Provider and Coding Plan preset catalog.
//!
//! Adapted from Cookieboty/nomi-ai (`apps/desktop-electron/internal/ai-runtime/src/providers/presets.ts`,
//! MIT License, Copyright (c) 2026 Cookieboty and contributors) and extended with
//! additional verified Coding Plan presets. Presets are prefill templates plus
//! protocol/quirk metadata; saved providers remain fully editable entities.

use std::collections::HashMap;
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::providers::Wire;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum PresetCategory {
    Custom,
    Vendor,
    Platform,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PresetModel {
    pub id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ctx: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_output: Option<u64>,
    #[serde(default)]
    pub reasoning: bool,
    #[serde(default)]
    pub vision: bool,
    #[serde(default = "default_true")]
    pub tool_calling: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderQuirks {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_tools: Option<usize>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub drop_params: Vec<String>,
    #[serde(default)]
    pub reasoning_passback: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prefer_wire: Option<Wire>,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub extra_body: HashMap<String, Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderPreset {
    pub id: String,
    pub name: String,
    pub name_en: String,
    pub category: PresetCategory,
    pub wire: Wire,
    pub base_url: String,
    pub default_model: String,
    pub models: Vec<String>,
    pub requires_api_key: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub website_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub api_key_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub docs_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub models_endpoint: Option<bool>,
    pub verified: bool,
    pub checked_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    #[serde(default)]
    pub keywords: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hint_en: Option<String>,
    #[serde(default)]
    pub coding_plan: bool,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    pub urls: HashMap<String, String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub model_meta: Vec<PresetModel>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quirks: Option<ProviderQuirks>,
}

pub const PRESETS_CHECKED_AT: &str = "2026-10-21";

fn urls(pairs: &[(&str, &str)]) -> HashMap<String, String> {
    pairs
        .iter()
        .map(|(k, v)| ((*k).to_string(), (*v).to_string()))
        .collect()
}

fn s(values: &[&str]) -> Vec<String> {
    values.iter().map(|v| (*v).to_string()).collect()
}

fn model(
    id: &str,
    ctx: Option<u64>,
    max_output: Option<u64>,
    reasoning: bool,
    vision: bool,
) -> PresetModel {
    PresetModel {
        id: id.to_string(),
        ctx,
        max_output,
        reasoning,
        vision,
        tool_calling: true,
    }
}

/// The catalog is immutable preset metadata; build it once per process and
/// share the slice with every list/find/probe caller.
pub fn provider_presets() -> &'static [ProviderPreset] {
    static PRESETS: OnceLock<Vec<ProviderPreset>> = OnceLock::new();
    PRESETS.get_or_init(|| vec![
        ProviderPreset {
            id: "custom".into(),
            name: "自定义配置".into(),
            name_en: "Custom".into(),
            category: PresetCategory::Custom,
            wire: Wire::OpenaiChat,
            base_url: String::new(),
            default_model: String::new(),
            models: vec![],
            requires_api_key: false,
            website_url: None,
            api_key_url: None,
            docs_url: None,
            models_endpoint: None,
            verified: true,
            checked_at: PRESETS_CHECKED_AT.into(),
            icon: None,
            keywords: s(&["custom", "openai", "anthropic", "compatible"]),
            hint: Some("手动填写请求地址和 API Key".into()),
            hint_en: Some("Enter endpoint URL and API key manually".into()),
            coding_plan: false,
            urls: HashMap::new(),
            model_meta: vec![],
            quirks: None,
        },
        // ------------------------------------------------------------------ Vendors
        ProviderPreset {
            id: "openai".into(),
            name: "OpenAI".into(),
            name_en: "OpenAI".into(),
            category: PresetCategory::Vendor,
            wire: Wire::OpenaiResponses,
            base_url: "https://api.openai.com/v1".into(),
            default_model: "gpt-4.1".into(),
            models: s(&["gpt-5.4", "gpt-5", "gpt-4.1", "gpt-4.1-mini", "o4-mini"]),
            requires_api_key: true,
            website_url: Some("https://platform.openai.com".into()),
            api_key_url: Some("https://platform.openai.com/api-keys".into()),
            docs_url: Some("https://platform.openai.com/docs/models".into()),
            models_endpoint: Some(true),
            verified: true,
            checked_at: PRESETS_CHECKED_AT.into(),
            icon: Some("openai".into()),
            keywords: s(&["gpt", "chatgpt", "o3", "o4"]),
            hint: Some("api.openai.com · 支持 Responses / Chat".into()),
            hint_en: Some("api.openai.com · Responses & Chat API".into()),
            coding_plan: false,
            urls: urls(&[
                ("chat", "https://api.openai.com/v1"),
                ("responses", "https://api.openai.com/v1"),
            ]),
            model_meta: vec![
                model("gpt-5.4", Some(400_000), Some(128_000), true, true),
                model("gpt-5", Some(400_000), Some(128_000), true, true),
                model("gpt-4.1", Some(1_047_576), Some(32_768), false, true),
                model("gpt-4.1-mini", Some(1_047_576), Some(32_768), false, true),
                model("o4-mini", Some(200_000), Some(100_000), true, true),
            ],
            quirks: None,
        },
        ProviderPreset {
            id: "anthropic".into(),
            name: "Anthropic".into(),
            name_en: "Anthropic".into(),
            category: PresetCategory::Vendor,
            wire: Wire::Anthropic,
            base_url: "https://api.anthropic.com".into(),
            default_model: "claude-sonnet-4-5".into(),
            models: s(&["claude-opus-4-5", "claude-sonnet-4-5", "claude-haiku-4-5"]),
            requires_api_key: true,
            website_url: Some("https://console.anthropic.com".into()),
            api_key_url: Some("https://console.anthropic.com/settings/keys".into()),
            docs_url: Some("https://docs.anthropic.com/en/docs/about-claude/models/overview".into()),
            models_endpoint: Some(true),
            verified: true,
            checked_at: PRESETS_CHECKED_AT.into(),
            icon: Some("anthropic".into()),
            keywords: s(&["claude", "sonnet", "opus", "haiku"]),
            hint: Some("api.anthropic.com · 原生 Messages 协议".into()),
            hint_en: Some("api.anthropic.com · Native Messages API".into()),
            coding_plan: false,
            urls: urls(&[("messages", "https://api.anthropic.com")]),
            model_meta: vec![
                model("claude-opus-4-5", Some(200_000), Some(64_000), true, true),
                model("claude-sonnet-4-5", Some(200_000), Some(64_000), true, true),
                model("claude-haiku-4-5", Some(200_000), Some(64_000), true, true),
            ],
            quirks: None,
        },
        ProviderPreset {
            id: "gemini".into(),
            name: "Google Gemini".into(),
            name_en: "Google Gemini".into(),
            category: PresetCategory::Vendor,
            wire: Wire::OpenaiChat,
            base_url: "https://generativelanguage.googleapis.com/v1beta/openai".into(),
            default_model: "gemini-2.5-pro".into(),
            models: s(&["gemini-2.5-pro", "gemini-2.5-flash"]),
            requires_api_key: true,
            website_url: Some("https://aistudio.google.com".into()),
            api_key_url: Some("https://aistudio.google.com/app/apikey".into()),
            docs_url: Some("https://ai.google.dev/gemini-api/docs/openai".into()),
            models_endpoint: Some(true),
            verified: true,
            checked_at: PRESETS_CHECKED_AT.into(),
            icon: Some("gemini".into()),
            keywords: s(&["google", "谷歌", "aistudio"]),
            hint: Some("aistudio.google.com · 支持原生 Gemini 与 OpenAI 兼容端点".into()),
            hint_en: Some("aistudio.google.com · Native Gemini & OpenAI-compat".into()),
            coding_plan: false,
            urls: urls(&[
                ("gemini", "https://generativelanguage.googleapis.com/v1beta"),
                ("chat", "https://generativelanguage.googleapis.com/v1beta/openai"),
            ]),
            model_meta: vec![
                model("gemini-2.5-pro", Some(1_048_576), Some(65_536), true, true),
                model("gemini-2.5-flash", Some(1_048_576), Some(65_536), true, true),
            ],
            quirks: None,
        },
        ProviderPreset {
            id: "deepseek".into(),
            name: "DeepSeek".into(),
            name_en: "DeepSeek".into(),
            category: PresetCategory::Vendor,
            wire: Wire::OpenaiChat,
            base_url: "https://api.deepseek.com".into(),
            default_model: "deepseek-v4-pro".into(),
            models: s(&["deepseek-v4-pro", "deepseek-flash", "deepseek-chat", "deepseek-reasoner"]),
            requires_api_key: true,
            website_url: Some("https://platform.deepseek.com".into()),
            api_key_url: Some("https://platform.deepseek.com/api_keys".into()),
            docs_url: Some("https://api-docs.deepseek.com/".into()),
            models_endpoint: Some(true),
            verified: true,
            checked_at: PRESETS_CHECKED_AT.into(),
            icon: Some("deepseek".into()),
            keywords: s(&["深度求索", "r1", "v3", "v4"]),
            hint: Some("api.deepseek.com · 支持 Chat / Responses / Anthropic".into()),
            hint_en: Some("api.deepseek.com · Chat, Responses & Anthropic".into()),
            coding_plan: false,
            urls: urls(&[
                ("chat", "https://api.deepseek.com"),
                ("responses", "https://api.deepseek.com"),
                ("messages", "https://api.deepseek.com/anthropic"),
            ]),
            model_meta: vec![
                model("deepseek-v4-pro", Some(1_000_000), Some(393_216), true, false),
                model("deepseek-flash", Some(1_000_000), Some(393_216), true, true),
                model("deepseek-chat", Some(128_000), Some(8_192), false, false),
                model("deepseek-reasoner", Some(128_000), Some(65_536), true, false),
            ],
            quirks: Some(ProviderQuirks { reasoning_passback: true, ..ProviderQuirks::default() }),
        },
        ProviderPreset {
            id: "kimi".into(),
            name: "Kimi".into(),
            name_en: "Kimi (Moonshot)".into(),
            category: PresetCategory::Vendor,
            wire: Wire::OpenaiChat,
            base_url: "https://api.moonshot.cn/v1".into(),
            default_model: "kimi-k3".into(),
            models: s(&["kimi-k3", "kimi-k2.7-code", "kimi-k2.6"]),
            requires_api_key: true,
            website_url: Some("https://platform.moonshot.cn".into()),
            api_key_url: Some("https://platform.moonshot.cn/console/api-keys".into()),
            docs_url: Some("https://platform.moonshot.cn/docs/guide/start-using-kimi-api".into()),
            models_endpoint: Some(true),
            verified: true,
            checked_at: PRESETS_CHECKED_AT.into(),
            icon: Some("kimi".into()),
            keywords: s(&["moonshot", "月之暗面", "k2", "k3"]),
            hint: Some("api.moonshot.cn · 支持 Chat / Responses / Anthropic".into()),
            hint_en: Some("api.moonshot.cn · Chat, Responses & Anthropic".into()),
            coding_plan: false,
            urls: urls(&[
                ("chat", "https://api.moonshot.cn/v1"),
                ("responses", "https://api.moonshot.cn/v1"),
                ("messages", "https://api.moonshot.cn/anthropic"),
            ]),
            model_meta: vec![
                model("kimi-k3", Some(1_000_000), Some(1_048_576), true, true),
                model("kimi-k2.7-code", Some(262_144), None, true, true),
                model("kimi-k2.6", Some(262_144), None, true, true),
            ],
            quirks: Some(ProviderQuirks {
                drop_params: s(&["temperature", "top_p", "n", "presence_penalty", "frequency_penalty"]),
                reasoning_passback: true,
                ..ProviderQuirks::default()
            }),
        },
        ProviderPreset {
            id: "zhipu".into(),
            name: "Zhipu GLM".into(),
            name_en: "Zhipu GLM".into(),
            category: PresetCategory::Vendor,
            wire: Wire::OpenaiChat,
            base_url: "https://open.bigmodel.cn/api/paas/v4".into(),
            default_model: "glm-5.3".into(),
            models: s(&["glm-5.3", "glm-5.3-flash", "glm-5.2", "glm-5.1"]),
            requires_api_key: true,
            website_url: Some("https://open.bigmodel.cn".into()),
            api_key_url: Some("https://open.bigmodel.cn/usercenter/apikeys".into()),
            docs_url: Some("https://docs.bigmodel.cn/cn/guide/develop/openai/introduction".into()),
            models_endpoint: None,
            verified: true,
            checked_at: PRESETS_CHECKED_AT.into(),
            icon: Some("zhipu".into()),
            keywords: s(&["智谱", "glm", "bigmodel"]),
            hint: Some("open.bigmodel.cn · 按量付费端点".into()),
            hint_en: Some("open.bigmodel.cn · Pay-as-you-go endpoint".into()),
            coding_plan: false,
            urls: urls(&[
                ("chat", "https://open.bigmodel.cn/api/paas/v4"),
                ("messages", "https://open.bigmodel.cn/api/anthropic"),
            ]),
            model_meta: vec![
                model("glm-5.3", Some(1_000_000), Some(131_072), true, false),
                model("glm-5.3-flash", Some(1_000_000), Some(131_072), true, true),
                model("glm-5.2", Some(1_000_000), Some(131_072), true, false),
                model("glm-5.1", Some(200_000), Some(131_072), true, false),
            ],
            quirks: Some(ProviderQuirks { max_tools: Some(128), reasoning_passback: true, ..ProviderQuirks::default() }),
        },
        ProviderPreset {
            id: "qwen".into(),
            name: "通义千问 百炼".into(),
            name_en: "Qwen (Alibaba Bailian)".into(),
            category: PresetCategory::Vendor,
            wire: Wire::OpenaiChat,
            base_url: "https://dashscope.aliyuncs.com/compatible-mode/v1".into(),
            default_model: "qwen3.8-max".into(),
            models: s(&["qwen3.8-max", "qwen3.8-flash", "qwen3.7-plus"]),
            requires_api_key: true,
            website_url: Some("https://bailian.console.aliyun.com".into()),
            api_key_url: Some("https://bailian.console.aliyun.com/?apiKey=1".into()),
            docs_url: Some("https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope".into()),
            models_endpoint: None,
            verified: true,
            checked_at: PRESETS_CHECKED_AT.into(),
            icon: Some("qwen".into()),
            keywords: s(&["qwen", "阿里", "百炼", "aliyun", "dashscope", "通义"]),
            hint: Some("dashscope.aliyuncs.com · 支持 Chat / Responses / Anthropic".into()),
            hint_en: Some("dashscope.aliyuncs.com · Chat, Responses & Anthropic".into()),
            coding_plan: false,
            urls: urls(&[
                ("chat", "https://dashscope.aliyuncs.com/compatible-mode/v1"),
                ("responses", "https://dashscope.aliyuncs.com/compatible-mode/v1"),
                ("messages", "https://dashscope.aliyuncs.com/apps/anthropic"),
            ]),
            model_meta: vec![
                model("qwen3.8-max", Some(1_000_000), Some(131_072), true, true),
                model("qwen3.8-flash", Some(1_000_000), Some(131_072), true, true),
                model("qwen3.7-plus", Some(1_000_000), Some(65_536), true, true),
            ],
            quirks: None,
        },
        // ------------------------------------------------------------------ Coding Plans
        ProviderPreset {
            id: "zhipu-coding".into(),
            name: "GLM Coding Plan".into(),
            name_en: "GLM Coding Plan".into(),
            category: PresetCategory::Vendor,
            wire: Wire::Anthropic,
            base_url: "https://open.bigmodel.cn/api/anthropic".into(),
            default_model: "glm-5.3".into(),
            models: s(&["glm-5.3", "glm-5.3-flash", "glm-5.2"]),
            requires_api_key: true,
            website_url: Some("https://bigmodel.cn/claude-code".into()),
            api_key_url: Some("https://open.bigmodel.cn/usercenter/apikeys".into()),
            docs_url: Some("https://docs.bigmodel.cn/cn/coding-plan/quick-start".into()),
            models_endpoint: None,
            verified: true,
            checked_at: PRESETS_CHECKED_AT.into(),
            icon: Some("zhipu".into()),
            keywords: s(&["智谱", "glm", "coding plan", "编程套餐", "套餐"]),
            hint: Some("编程套餐专用 Key · Anthropic / Coding Chat 端点".into()),
            hint_en: Some("Dedicated key for GLM Coding Plan".into()),
            coding_plan: true,
            urls: urls(&[
                ("chat", "https://open.bigmodel.cn/api/coding/paas/v4"),
                ("messages", "https://open.bigmodel.cn/api/anthropic"),
            ]),
            model_meta: vec![
                model("glm-5.3", Some(1_000_000), Some(131_072), true, false),
                model("glm-5.3-flash", Some(1_000_000), Some(131_072), true, true),
            ],
            quirks: Some(ProviderQuirks { max_tools: Some(128), reasoning_passback: true, ..ProviderQuirks::default() }),
        },
        ProviderPreset {
            id: "qwen-coding".into(),
            name: "百炼 Coding Plan".into(),
            name_en: "Bailian Coding Plan".into(),
            category: PresetCategory::Vendor,
            wire: Wire::Anthropic,
            base_url: "https://coding.dashscope.aliyuncs.com/apps/anthropic".into(),
            default_model: "qwen3.7-plus".into(),
            models: s(&["qwen3.7-plus", "qwen3-coder-plus", "qwen3.8-max"]),
            requires_api_key: true,
            website_url: Some("https://bailian.console.aliyun.com".into()),
            api_key_url: Some("https://bailian.console.aliyun.com".into()),
            docs_url: Some("https://help.aliyun.com/zh/model-studio/coding-plan-faq".into()),
            models_endpoint: None,
            verified: true,
            checked_at: PRESETS_CHECKED_AT.into(),
            icon: Some("qwen".into()),
            keywords: s(&["qwen", "通义", "百炼", "coding plan", "编程套餐", "套餐"]),
            hint: Some("编程套餐专用 Key · 支持 Anthropic 与 OpenAI Chat".into()),
            hint_en: Some("Dedicated key for Bailian Coding Plan".into()),
            coding_plan: true,
            urls: urls(&[
                ("chat", "https://coding.dashscope.aliyuncs.com/v1"),
                ("messages", "https://coding.dashscope.aliyuncs.com/apps/anthropic"),
            ]),
            model_meta: vec![
                model("qwen3.7-plus", Some(1_000_000), Some(65_536), true, true),
            ],
            quirks: None,
        },
        ProviderPreset {
            id: "kimi-coding".into(),
            name: "Kimi Coding Plan".into(),
            name_en: "Kimi Coding Plan".into(),
            category: PresetCategory::Vendor,
            wire: Wire::Anthropic,
            base_url: "https://api.kimi.com/coding".into(),
            default_model: "kimi-for-coding".into(),
            models: s(&["kimi-for-coding", "kimi-k2.7-code"]),
            requires_api_key: true,
            website_url: Some("https://www.kimi.com/coding".into()),
            api_key_url: Some("https://www.kimi.com/coding".into()),
            docs_url: Some("https://www.kimi.com/coding/docs".into()),
            models_endpoint: None,
            verified: true,
            checked_at: PRESETS_CHECKED_AT.into(),
            icon: Some("kimi".into()),
            keywords: s(&["kimi", "moonshot", "coding plan", "编程套餐", "套餐"]),
            hint: Some("编程套餐专用 Key · Anthropic 协议端点".into()),
            hint_en: Some("Dedicated key for Kimi Coding Plan".into()),
            coding_plan: true,
            urls: urls(&[
                ("messages", "https://api.kimi.com/coding"),
                ("chat", "https://api.moonshot.cn/v1"),
            ]),
            model_meta: vec![
                model("kimi-for-coding", Some(262_144), Some(65_536), true, true),
                model("kimi-k2.7-code", Some(262_144), None, true, true),
            ],
            quirks: Some(ProviderQuirks {
                drop_params: s(&["temperature", "top_p", "n", "presence_penalty", "frequency_penalty"]),
                reasoning_passback: true,
                ..ProviderQuirks::default()
            }),
        },
        ProviderPreset {
            id: "minimax-coding".into(),
            name: "MiniMax Coding Plan".into(),
            name_en: "MiniMax Coding Plan".into(),
            category: PresetCategory::Vendor,
            wire: Wire::Anthropic,
            base_url: "https://api.minimaxi.com/anthropic".into(),
            default_model: "MiniMax-M3".into(),
            models: s(&["MiniMax-M3", "MiniMax-M3.1-Flash", "MiniMax-M2.5"]),
            requires_api_key: true,
            website_url: Some("https://platform.minimaxi.com".into()),
            api_key_url: Some("https://platform.minimaxi.com/user-center/basic-information/interface-key".into()),
            docs_url: Some("https://platform.minimaxi.com/docs/guides/text-ai-coding-tools".into()),
            models_endpoint: None,
            verified: true,
            checked_at: PRESETS_CHECKED_AT.into(),
            icon: Some("minimax".into()),
            keywords: s(&["minimax", "coding plan", "编程套餐", "套餐"]),
            hint: Some("编程套餐专用 Key · Anthropic / Chat 端点".into()),
            hint_en: Some("Dedicated key for MiniMax Coding Plan".into()),
            coding_plan: true,
            urls: urls(&[
                ("messages", "https://api.minimaxi.com/anthropic"),
                ("chat", "https://api.minimax.cn/v1"),
            ]),
            model_meta: vec![
                model("MiniMax-M3", Some(1_000_000), Some(524_288), true, true),
                model("MiniMax-M3.1-Flash", Some(1_000_000), Some(524_288), true, true),
            ],
            quirks: Some(ProviderQuirks {
                drop_params: s(&["service_tier"]),
                reasoning_passback: true,
                extra_body: HashMap::from([("chat".into(), json!({ "reasoning_split": true }))]),
                ..ProviderQuirks::default()
            }),
        },
        ProviderPreset {
            id: "volcengine-coding".into(),
            name: "火山方舟 Coding Plan".into(),
            name_en: "Volcengine Ark Coding Plan".into(),
            category: PresetCategory::Vendor,
            wire: Wire::Anthropic,
            base_url: "https://ark.cn-beijing.volces.com/api/coding".into(),
            default_model: "ark-code-latest".into(),
            models: s(&["ark-code-latest", "doubao-seed-code"]),
            requires_api_key: true,
            website_url: Some("https://console.volcengine.com/ark".into()),
            api_key_url: Some("https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey".into()),
            docs_url: Some("https://www.volcengine.com/docs/82379".into()),
            models_endpoint: None,
            verified: true,
            checked_at: PRESETS_CHECKED_AT.into(),
            icon: Some("doubao".into()),
            keywords: s(&["doubao", "volcengine", "ark", "字节", "火山", "coding plan", "编程套餐", "套餐"]),
            hint: Some("火山方舟编程套餐专用 Key".into()),
            hint_en: Some("Dedicated key for Volcengine Ark Coding Plan".into()),
            coding_plan: true,
            urls: urls(&[
                ("messages", "https://ark.cn-beijing.volces.com/api/coding"),
                ("chat", "https://ark.cn-beijing.volces.com/api/coding/v3"),
            ]),
            model_meta: vec![
                model("ark-code-latest", Some(256_000), Some(32_768), true, true),
            ],
            quirks: None,
        },
        // ------------------------------------------------------------------ More Vendors
        ProviderPreset {
            id: "doubao".into(),
            name: "火山方舟 豆包".into(),
            name_en: "Doubao (Volcengine Ark)".into(),
            category: PresetCategory::Vendor,
            wire: Wire::OpenaiChat,
            base_url: "https://ark.cn-beijing.volces.com/api/v3".into(),
            default_model: String::new(),
            models: vec![],
            requires_api_key: true,
            website_url: Some("https://console.volcengine.com/ark".into()),
            api_key_url: Some("https://console.volcengine.com/ark".into()),
            docs_url: Some("https://docs.volcengine.com/docs/ark/compatible-with-openai-sdk?lang=zh".into()),
            models_endpoint: None,
            verified: true,
            checked_at: PRESETS_CHECKED_AT.into(),
            icon: Some("doubao".into()),
            keywords: s(&["doubao", "volcengine", "ark", "字节", "豆包"]),
            hint: Some("ark.cn-beijing.volces.com · 填写模型或接入点 ID".into()),
            hint_en: Some("ark.cn-beijing.volces.com · Model or endpoint ID".into()),
            coding_plan: false,
            urls: urls(&[("chat", "https://ark.cn-beijing.volces.com/api/v3")]),
            model_meta: vec![],
            quirks: None,
        },
        ProviderPreset {
            id: "minimax".into(),
            name: "MiniMax".into(),
            name_en: "MiniMax".into(),
            category: PresetCategory::Vendor,
            wire: Wire::OpenaiChat,
            base_url: "https://api.minimax.cn/v1".into(),
            default_model: "MiniMax-M3".into(),
            models: s(&["MiniMax-M3", "MiniMax-M3.1-Flash"]),
            requires_api_key: true,
            website_url: Some("https://platform.minimaxi.com".into()),
            api_key_url: Some("https://platform.minimaxi.com".into()),
            docs_url: Some("https://platform.minimaxi.com/docs/api-reference/text-openai-api".into()),
            models_endpoint: None,
            verified: true,
            checked_at: PRESETS_CHECKED_AT.into(),
            icon: Some("minimax".into()),
            keywords: s(&["minimax", "海螺"]),
            hint: Some("api.minimax.cn · 支持 Chat 与 Anthropic".into()),
            hint_en: Some("api.minimax.cn · Chat & Anthropic".into()),
            coding_plan: false,
            urls: urls(&[
                ("chat", "https://api.minimax.cn/v1"),
                ("messages", "https://api.minimax.cn/anthropic"),
            ]),
            model_meta: vec![
                model("MiniMax-M3", Some(1_000_000), Some(524_288), true, true),
                model("MiniMax-M3.1-Flash", Some(1_000_000), Some(524_288), true, true),
            ],
            quirks: Some(ProviderQuirks {
                drop_params: s(&["service_tier"]),
                reasoning_passback: true,
                extra_body: HashMap::from([("chat".into(), json!({ "reasoning_split": true }))]),
                ..ProviderQuirks::default()
            }),
        },
        ProviderPreset {
            id: "xai".into(),
            name: "xAI Grok".into(),
            name_en: "xAI Grok".into(),
            category: PresetCategory::Vendor,
            wire: Wire::OpenaiResponses,
            base_url: "https://api.x.ai/v1".into(),
            default_model: "grok-4".into(),
            models: s(&["grok-4", "grok-3", "grok-3-mini"]),
            requires_api_key: true,
            website_url: Some("https://console.x.ai".into()),
            api_key_url: Some("https://console.x.ai".into()),
            docs_url: Some("https://docs.x.ai/docs/models".into()),
            models_endpoint: Some(true),
            verified: true,
            checked_at: PRESETS_CHECKED_AT.into(),
            icon: Some("xai".into()),
            keywords: s(&["grok", "xai"]),
            hint: Some("api.x.ai · 支持 Responses / Chat".into()),
            hint_en: Some("api.x.ai · Responses & Chat".into()),
            coding_plan: false,
            urls: urls(&[
                ("responses", "https://api.x.ai/v1"),
                ("chat", "https://api.x.ai/v1"),
            ]),
            model_meta: vec![
                model("grok-4", Some(256_000), Some(65_536), true, true),
            ],
            quirks: None,
        },
        // ------------------------------------------------------------------ Platforms & Local
        ProviderPreset {
            id: "openrouter".into(),
            name: "OpenRouter".into(),
            name_en: "OpenRouter".into(),
            category: PresetCategory::Platform,
            wire: Wire::OpenaiChat,
            base_url: "https://openrouter.ai/api/v1".into(),
            default_model: "anthropic/claude-sonnet-4-5".into(),
            models: s(&["anthropic/claude-sonnet-4-5", "openai/gpt-4.1", "google/gemini-2.5-pro"]),
            requires_api_key: true,
            website_url: Some("https://openrouter.ai".into()),
            api_key_url: Some("https://openrouter.ai/keys".into()),
            docs_url: Some("https://openrouter.ai/docs/api/api-reference/models/get-models".into()),
            models_endpoint: Some(true),
            verified: true,
            checked_at: PRESETS_CHECKED_AT.into(),
            icon: Some("openrouter".into()),
            keywords: s(&["openrouter", "聚合", "路由"]),
            hint: Some("openrouter.ai · 用「获取模型」选择".into()),
            hint_en: Some("openrouter.ai · Use Fetch Models to browse".into()),
            coding_plan: false,
            urls: urls(&[
                ("chat", "https://openrouter.ai/api/v1"),
                ("responses", "https://openrouter.ai/api/v1"),
                ("messages", "https://openrouter.ai/api"),
            ]),
            model_meta: vec![],
            quirks: None,
        },
        ProviderPreset {
            id: "siliconflow".into(),
            name: "SiliconFlow 硅基流动".into(),
            name_en: "SiliconFlow".into(),
            category: PresetCategory::Platform,
            wire: Wire::OpenaiChat,
            base_url: "https://api.siliconflow.cn/v1".into(),
            default_model: "deepseek-ai/DeepSeek-V3".into(),
            models: s(&["deepseek-ai/DeepSeek-V3", "deepseek-ai/DeepSeek-R1", "Qwen/Qwen2.5-72B-Instruct"]),
            requires_api_key: true,
            website_url: Some("https://siliconflow.cn".into()),
            api_key_url: Some("https://cloud.siliconflow.cn/account/ak".into()),
            docs_url: Some("https://docs.siliconflow.cn/cn/userguide/capabilities/text-generation".into()),
            models_endpoint: Some(true),
            verified: true,
            checked_at: PRESETS_CHECKED_AT.into(),
            icon: Some("siliconcloud".into()),
            keywords: s(&["硅基", "siliconflow", "siliconcloud"]),
            hint: Some("api.siliconflow.cn · 用「获取模型」选择".into()),
            hint_en: Some("api.siliconflow.cn · Use Fetch Models".into()),
            coding_plan: false,
            urls: urls(&[("chat", "https://api.siliconflow.cn/v1")]),
            model_meta: vec![],
            quirks: None,
        },
        ProviderPreset {
            id: "amux".into(),
            name: "Amux AI".into(),
            name_en: "Amux AI".into(),
            category: PresetCategory::Platform,
            wire: Wire::OpenaiChat,
            base_url: "https://gateway.amux.ai/v1".into(),
            default_model: String::new(),
            models: vec![],
            requires_api_key: true,
            website_url: Some("https://amux.ai".into()),
            api_key_url: Some("https://amux.ai".into()),
            docs_url: Some("https://amux.ai/api-reference".into()),
            models_endpoint: Some(true),
            verified: true,
            checked_at: "2026-10-12".into(),
            icon: Some("amux".into()),
            keywords: s(&["amux", "gateway"]),
            hint: Some("amux.ai · 用「获取模型」选择（ID 形如 vendor/model）".into()),
            hint_en: Some("amux.ai · Use Fetch Models (IDs like vendor/model)".into()),
            coding_plan: false,
            urls: urls(&[
                ("chat", "https://gateway.amux.ai/v1"),
                ("responses", "https://gateway.amux.ai/v1"),
                ("messages", "https://gateway.amux.ai/v1"),
            ]),
            model_meta: vec![],
            quirks: None,
        },
        ProviderPreset {
            id: "ollama".into(),
            name: "Ollama（本地）".into(),
            name_en: "Ollama (local)".into(),
            category: PresetCategory::Platform,
            wire: Wire::OpenaiChat,
            base_url: "http://localhost:11434/v1".into(),
            default_model: "qwen2.5:14b".into(),
            models: vec![],
            requires_api_key: false,
            website_url: Some("https://ollama.com".into()),
            api_key_url: None,
            docs_url: Some("https://docs.ollama.com/api/openai-compatibility".into()),
            models_endpoint: Some(true),
            verified: true,
            checked_at: PRESETS_CHECKED_AT.into(),
            icon: Some("ollama".into()),
            keywords: s(&["local", "本地", "ollama"]),
            hint: Some("本地服务 · 用「获取模型」列出已下载的模型".into()),
            hint_en: Some("Local service · Fetch Models lists pulled models".into()),
            coding_plan: false,
            urls: urls(&[("chat", "http://localhost:11434/v1")]),
            model_meta: vec![],
            quirks: None,
        },
        ProviderPreset {
            id: "lmstudio".into(),
            name: "LM Studio（本地）".into(),
            name_en: "LM Studio (local)".into(),
            category: PresetCategory::Platform,
            wire: Wire::OpenaiChat,
            base_url: "http://localhost:1234/v1".into(),
            default_model: String::new(),
            models: vec![],
            requires_api_key: false,
            website_url: Some("https://lmstudio.ai".into()),
            api_key_url: None,
            docs_url: Some("https://lmstudio.ai/docs/app/api/endpoints/openai".into()),
            models_endpoint: Some(true),
            verified: true,
            checked_at: PRESETS_CHECKED_AT.into(),
            icon: Some("lmstudio".into()),
            keywords: s(&["local", "本地", "lmstudio"]),
            hint: Some("本地服务 · 用「获取模型」列出已加载的模型".into()),
            hint_en: Some("Local service · Fetch Models lists loaded models".into()),
            coding_plan: false,
            urls: urls(&[("chat", "http://localhost:1234/v1")]),
            model_meta: vec![],
            quirks: None,
        },
    ]).as_slice()
}

pub fn find_preset(id: &str) -> Option<&'static ProviderPreset> {
    provider_presets().iter().find(|preset| preset.id == id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn presets_cover_all_nomi_vendors_platforms_and_coding_plans() {
        let list = provider_presets();
        assert!(
            list.len() >= 21,
            "expected >= 21 presets, got {}",
            list.len()
        );
        for expected in [
            "custom",
            "openai",
            "anthropic",
            "gemini",
            "deepseek",
            "kimi",
            "zhipu",
            "qwen",
            "zhipu-coding",
            "qwen-coding",
            "kimi-coding",
            "minimax-coding",
            "volcengine-coding",
            "doubao",
            "minimax",
            "xai",
            "openrouter",
            "siliconflow",
            "amux",
            "ollama",
            "lmstudio",
        ] {
            assert!(
                list.iter().any(|p| p.id == expected),
                "missing preset {expected}"
            );
        }
        let coding_plans: Vec<_> = list.iter().filter(|p| p.coding_plan).collect();
        assert!(coding_plans.len() >= 5);
        assert!(
            find_preset("deepseek")
                .unwrap()
                .quirks
                .as_ref()
                .unwrap()
                .reasoning_passback
        );
        assert!(
            find_preset("kimi")
                .unwrap()
                .quirks
                .as_ref()
                .unwrap()
                .drop_params
                .contains(&"temperature".to_string())
        );
        assert_eq!(
            find_preset("zhipu-coding")
                .unwrap()
                .quirks
                .as_ref()
                .unwrap()
                .max_tools,
            Some(128)
        );
        assert!(std::ptr::eq(provider_presets(), provider_presets()));
        let listed = provider_presets()
            .iter()
            .find(|preset| preset.id == "deepseek")
            .unwrap();
        assert!(std::ptr::eq(find_preset("deepseek").unwrap(), listed));
    }
}
