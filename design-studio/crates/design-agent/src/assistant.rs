//! Model calls. The first choice is the active provider (Grok when configured).
//! Token-plan and generic API endpoints share the OpenAI chat wire; Anthropic
//! token plans use the Messages API. CC Switch is the local router at
//! `/v1/chat/completions`. A failed provider call does not silently edit the
//! page with the local rule template.

use serde::Serialize;
use serde_json::{Value, json};

use crate::items::TurnItem;
use crate::operations::DesignContext;
use crate::privacy::{
    PrivacyConfig, apply_privacy_to_messages, is_local_url, restore_full, restore_json_value,
};
use crate::providers::{
    Provider, ProviderKind, Wire, anthropic_url_opts, chat_url_opts, tool_schema,
};
use crate::skills::{SkillId, route_skills};

#[derive(Debug, Clone)]
pub struct ToolCall {
    pub id: String,
    pub name: String,
    pub arguments: Value,
}

#[derive(Debug, Clone)]
pub struct ModelTurn {
    pub plan: Option<String>,
    pub message: Option<String>,
    pub tool_calls: Vec<ToolCall>,
}

/// A configured provider failed. This is not a local-rule result.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderFailure {
    pub code: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<u16>,
    pub message: String,
}

impl ProviderFailure {
    fn new(code: &str, status: Option<u16>, message: impl Into<String>) -> Self {
        Self {
            code: code.to_string(),
            status,
            message: message.into(),
        }
    }

    pub fn http(status: u16) -> Self {
        let (code, head) = match status {
            401 => ("unauthorized", "模型服务拒绝访问（HTTP 401）".to_string()),
            429 => ("rate_limited", "模型服务限流（HTTP 429）".to_string()),
            503 => ("unavailable", "模型服务暂时不可用（HTTP 503）".to_string()),
            other => ("http_error", format!("模型服务返回 HTTP {other}")),
        };
        Self::new(
            code,
            Some(status),
            format!("{head}。没有改动画布。可以重试，或改用本机规则模板。"),
        )
    }

    pub fn timeout() -> Self {
        Self::new(
            "timeout",
            None,
            "模型服务超时。没有改动画布。可以重试，或改用本机规则模板。",
        )
    }

    pub fn invalid() -> Self {
        Self::new(
            "invalid_response",
            None,
            "模型服务返回了无法识别的内容。没有改动画布。可以重试，或改用本机规则模板。",
        )
    }

    pub fn unreachable() -> Self {
        Self::new(
            "network",
            None,
            "模型服务没有连上。没有改动画布。可以重试，或改用本机规则模板。",
        )
    }

    pub fn not_configured() -> Self {
        Self::new(
            "not_configured",
            None,
            "这条模型连接没有可用地址。没有改动画布。可以重试，或改用本机规则模板。",
        )
    }

    pub fn privacy_blocked(blocked_kinds: &[String]) -> Self {
        Self::new(
            "privacy_blocked",
            Some(400),
            format!(
                "外发保护已拦截：检测到设为拦截的敏感凭据（{}），请求未发往云端。可在「设置 → 路由与外发保护」调整动作。",
                blocked_kinds.join(" / ")
            ),
        )
    }
}

#[derive(Debug, Clone)]
pub struct TurnPrivacy {
    pub config: PrivacyConfig,
    pub known_secrets: Vec<String>,
    pub salt: u64,
}

impl Default for TurnPrivacy {
    fn default() -> Self {
        Self {
            config: PrivacyConfig::default(),
            known_secrets: Vec::new(),
            salt: 0,
        }
    }
}

fn provider_transport(error: reqwest::Error) -> ProviderFailure {
    if error.is_timeout() {
        ProviderFailure::timeout()
    } else {
        ProviderFailure::unreachable()
    }
}

fn json_object<const N: usize>(entries: [(&str, Value); N]) -> Value {
    let mut map = serde_json::Map::new();
    for (key, value) in entries {
        map.insert(key.to_string(), value);
    }
    Value::Object(map)
}

fn openai_tool_call_value(id: &str, name: &str, arguments: &Value) -> Value {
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

pub fn local_turn(
    latest: &str,
    earlier: &str,
    items: &[TurnItem],
    skills: &[SkillId],
    ctx: &DesignContext,
) -> ModelTurn {
    let current_turn = items
        .iter()
        .rev()
        .take_while(|item| !matches!(item, TurnItem::UserMessage { .. }));
    if let Some(action) = crate::skills::semantic_action_request(latest) {
        return ModelTurn {
            plan: None,
            message: Some(format!(
                "{action}需要理解图层语义，本机规则模式无法可靠完成。需先在设计助手设置中配置模型连接；本次没有修改画布。"
            )),
            tool_calls: Vec::new(),
        };
    }
    if skills.iter().all(|skill| *skill == SkillId::Critique)
        && (crate::skills::looks_read_only(latest) || !crate::skills::looks_like_mutation(latest))
    {
        return ModelTurn {
            plan: None,
            message: Some(answer_design_question(latest, items, ctx)),
            tool_calls: Vec::new(),
        };
    }
    if current_turn
        .clone()
        .any(|item| matches!(item, TurnItem::FunctionCallOutput { .. }))
    {
        let notes = current_turn
            .filter_map(|item| match item {
                TurnItem::McpToolCall {
                    error: Some(error), ..
                } => Some(error.as_str()),
                TurnItem::McpToolCall {
                    result: Some(result),
                    ..
                } => result.get("summary").and_then(Value::as_str),
                _ => None,
            })
            .collect::<Vec<_>>();
        let summary = if notes.is_empty() {
            "这一轮没有新的画布改动。".into()
        } else {
            notes.into_iter().rev().collect::<Vec<_>>().join(" ")
        };
        return ModelTurn {
            plan: None,
            message: Some(summary),
            tool_calls: Vec::new(),
        };
    }
    let plan = skills
        .iter()
        .map(|skill| format!("- {}", skill.guide()))
        .collect::<Vec<_>>()
        .join("\n");
    let tool_calls = crate::operations::tools_for(skills)
        .into_iter()
        .map(|name| ToolCall {
            id: format!("local-{name}"),
            name: name.into(),
            arguments: json!({}),
        })
        .collect();
    let _ = (latest, earlier, ctx);
    ModelTurn {
        plan: Some(plan),
        message: Some("按对话里选中的技能执行。".into()),
        tool_calls,
    }
}

pub async fn remote_turn(
    http: &reqwest::Client,
    provider: &Provider,
    latest: &str,
    skills: &[SkillId],
    items: &[TurnItem],
    ctx: &DesignContext,
    privacy: &TurnPrivacy,
    force_remote: bool,
) -> Result<ModelTurn, ProviderFailure> {
    let effective_base = provider.base_for_wire(provider.wire).trim();
    if provider.kind == ProviderKind::Local || effective_base.is_empty() {
        return Err(ProviderFailure::not_configured());
    }
    let system = format!(
        "你是 Futureox 的页面设计助手。只回答和修改设计：页面、画板、文字、颜色、字体、布局。不要写程序，不要建议代码。技能已经按这段对话选好：{}。\n{}\n{}",
        skills
            .iter()
            .map(|skill| skill.as_str())
            .collect::<Vec<_>>()
            .join(", "),
        skills
            .iter()
            .map(|skill| skill.guide())
            .collect::<Vec<_>>()
            .join("\n"),
        design_context_text(ctx)
    );
    let is_local_target =
        !force_remote && privacy.config.skip_localhost && is_local_url(effective_base);
    let apply_privacy = privacy.config.enabled && !is_local_target;
    let mut all_secrets = privacy.known_secrets.clone();
    for s in provider.effective_secrets() {
        if s.len() >= 8 && !all_secrets.iter().any(|existing| existing == &s) {
            all_secrets.push(s);
        }
    }
    let _ = latest;
    match provider.wire {
        Wire::OpenaiChat | Wire::OpenaiResponses | Wire::Gemini => {
            openai_turn(
                http,
                provider,
                effective_base,
                system,
                items,
                privacy,
                &all_secrets,
                apply_privacy,
            )
            .await
        }
        Wire::Anthropic => {
            anthropic_turn(
                http,
                provider,
                effective_base,
                system,
                items,
                privacy,
                &all_secrets,
                apply_privacy,
            )
            .await
        }
    }
}

fn restore_model_turn(
    mut turn: ModelTurn,
    restore_map: &std::collections::HashMap<String, String>,
) -> ModelTurn {
    if restore_map.is_empty() {
        return turn;
    }
    if let Some(ref mut plan) = turn.plan {
        *plan = restore_full(plan, restore_map);
    }
    if let Some(ref mut message) = turn.message {
        *message = restore_full(message, restore_map);
    }
    for call in &mut turn.tool_calls {
        restore_json_value(&mut call.arguments, restore_map);
    }
    turn
}

#[derive(Serialize)]
struct OpenAiTurnBody<'a> {
    model: &'a str,
    messages: &'a [Value],
    tools: &'a Value,
    tool_choice: &'static str,
}

async fn openai_turn(
    http: &reqwest::Client,
    provider: &Provider,
    effective_base: &str,
    mut system: String,
    items: &[TurnItem],
    privacy: &TurnPrivacy,
    known_secrets: &[String],
    apply_privacy: bool,
) -> Result<ModelTurn, ProviderFailure> {
    let mut messages = openai_messages(&system, items);
    let restore_map = if apply_privacy {
        let out = apply_privacy_to_messages(
            &mut system,
            &mut messages,
            &privacy.config,
            known_secrets,
            privacy.salt,
        );
        if !out.blocked_kinds.is_empty() {
            return Err(ProviderFailure::privacy_blocked(&out.blocked_kinds));
        }
        out.restore_map
    } else {
        std::collections::HashMap::new()
    };
    let body = OpenAiTurnBody {
        model: &provider.model,
        messages: &messages,
        tools: tool_schema(),
        tool_choice: "auto",
    };
    let response = http
        .post(chat_url_opts(effective_base, provider.full_url))
        .bearer_auth(&provider.secret)
        .json(&body)
        .send()
        .await
        .map_err(provider_transport)?;
    if !response.status().is_success() {
        let status = response.status().as_u16();
        let _ = response.bytes().await;
        return Err(ProviderFailure::http(status));
    }
    let body: Value = response
        .json()
        .await
        .map_err(|_| ProviderFailure::invalid())?;
    if body.pointer("/choices/0/message").is_none() {
        return Err(ProviderFailure::invalid());
    }
    let message = body
        .pointer("/choices/0/message")
        .cloned()
        .unwrap_or(json!({}));
    let text = message
        .get("content")
        .and_then(Value::as_str)
        .map(str::to_string);
    let tool_calls = message
        .get("tool_calls")
        .and_then(Value::as_array)
        .map(|calls| calls.iter().filter_map(parse_openai_call).collect())
        .unwrap_or_default();
    let turn = ModelTurn {
        plan: None,
        message: text,
        tool_calls,
    };
    if privacy.config.restore_on_return {
        Ok(restore_model_turn(turn, &restore_map))
    } else {
        Ok(turn)
    }
}

fn parse_openai_call(value: &Value) -> Option<ToolCall> {
    let name = value.pointer("/function/name")?.as_str()?.to_string();
    let arguments = value
        .pointer("/function/arguments")
        .and_then(Value::as_str)
        .and_then(|text| serde_json::from_str(text).ok())
        .unwrap_or_else(|| json!({}));
    Some(ToolCall {
        id: value
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or("call")
            .to_string(),
        name,
        arguments,
    })
}

#[derive(Serialize)]
struct AnthropicToolBody<'a> {
    name: &'a str,
    description: &'a str,
    input_schema: &'a Value,
}

#[derive(Serialize)]
struct AnthropicTurnBody<'a> {
    model: &'a str,
    max_tokens: u32,
    system: &'a str,
    messages: &'a [Value],
    tools: Vec<AnthropicToolBody<'a>>,
}

async fn anthropic_turn(
    http: &reqwest::Client,
    provider: &Provider,
    effective_base: &str,
    mut system: String,
    items: &[TurnItem],
    privacy: &TurnPrivacy,
    known_secrets: &[String],
    apply_privacy: bool,
) -> Result<ModelTurn, ProviderFailure> {
    let mut messages = anthropic_messages(items);
    let restore_map = if apply_privacy {
        let out = apply_privacy_to_messages(
            &mut system,
            &mut messages,
            &privacy.config,
            known_secrets,
            privacy.salt,
        );
        if !out.blocked_kinds.is_empty() {
            return Err(ProviderFailure::privacy_blocked(&out.blocked_kinds));
        }
        out.restore_map
    } else {
        std::collections::HashMap::new()
    };
    let schema = tool_schema();
    let tools = schema
        .as_array()
        .map(|tools| {
            tools
                .iter()
                .filter_map(|tool| {
                    Some(AnthropicToolBody {
                        name: tool.pointer("/function/name")?.as_str()?,
                        description: tool.pointer("/function/description")?.as_str()?,
                        input_schema: tool.pointer("/function/parameters")?,
                    })
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    let body = AnthropicTurnBody {
        model: &provider.model,
        max_tokens: 1024,
        system: &system,
        messages: &messages,
        tools,
    };
    let response = http
        .post(anthropic_url_opts(effective_base, provider.full_url))
        .header("x-api-key", &provider.secret)
        .header("anthropic-version", "2023-06-01")
        .json(&body)
        .send()
        .await
        .map_err(provider_transport)?;
    if !response.status().is_success() {
        let status = response.status().as_u16();
        let _ = response.bytes().await;
        return Err(ProviderFailure::http(status));
    }
    let body: Value = response
        .json()
        .await
        .map_err(|_| ProviderFailure::invalid())?;
    if body.get("content").is_none() {
        return Err(ProviderFailure::invalid());
    }
    let blocks = body
        .get("content")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let text = blocks
        .iter()
        .filter_map(|block| {
            if block.get("type").and_then(Value::as_str) == Some("text") {
                block.get("text").and_then(Value::as_str)
            } else {
                None
            }
        })
        .collect::<Vec<_>>()
        .join("\n");
    let tool_calls = blocks
        .iter()
        .filter(|block| block.get("type").and_then(Value::as_str) == Some("tool_use"))
        .map(|block| ToolCall {
            id: block
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or("tool")
                .into(),
            name: block
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .into(),
            arguments: block.get("input").cloned().unwrap_or_else(|| json!({})),
        })
        .collect();
    let turn = ModelTurn {
        plan: None,
        message: (!text.is_empty()).then_some(text),
        tool_calls,
    };
    if privacy.config.restore_on_return {
        Ok(restore_model_turn(turn, &restore_map))
    } else {
        Ok(turn)
    }
}

pub fn skills_for(latest: &str, earlier: &str, ctx: &DesignContext) -> Vec<SkillId> {
    route_skills(latest, earlier, ctx)
}

fn localized_kind(kind: &str) -> &str {
    match kind {
        "frame" => "画框",
        "section" => "分区",
        "group" => "分组",
        "text" => "文字",
        "vector" => "矢量",
        "rectangle" => "矩形",
        "ellipse" => "椭圆",
        "line" => "线条",
        "polygon" => "多边形",
        "star" => "星形",
        "slice" => "切片",
        "component" => "组件",
        "componentSet" => "组件集",
        "instance" => "实例",
        "graphic" => "图形",
        other => other,
    }
}

/// Codex `clone_history` sends the stored session back to the model. This is
/// the design-only slice of that: prior turns plus the live page, selection,
/// and node fields. It is not a coding transcript.
pub fn design_context_text(ctx: &DesignContext) -> String {
    let page_name = ctx
        .pages
        .iter()
        .find(|page| page.id == ctx.current_page_id)
        .map(|page| page.name.as_str())
        .unwrap_or("未命名");
    let target_id = ctx
        .target_page_id
        .clone()
        .filter(|id| !id.is_empty())
        .unwrap_or_else(|| ctx.current_page_id.clone());
    let target_name = ctx
        .pages
        .iter()
        .find(|page| page.id == target_id)
        .map(|page| page.name.as_str())
        .unwrap_or(page_name);
    let selection = if ctx.selection.is_empty() {
        "无".into()
    } else {
        ctx.selection
            .iter()
            .map(|id| {
                ctx.nodes
                    .iter()
                    .find(|node| &node.id == id)
                    .map(|node| node.name.as_str())
                    .unwrap_or(id.as_str())
            })
            .collect::<Vec<_>>()
            .join("、")
    };
    let layers = ctx
        .nodes
        .iter()
        .take(24)
        .map(|node| {
            format!(
                "{}（{}）{}{}{}{}{}{}{}",
                node.name,
                localized_kind(&node.kind),
                node.text
                    .as_ref()
                    .map(|text| format!(" 文字「{text}」"))
                    .unwrap_or_default(),
                node.fill
                    .as_ref()
                    .map(|fill| format!(" 填充 {fill}"))
                    .unwrap_or_default(),
                node.opacity
                    .map(|opacity| format!(" 不透明度 {opacity}"))
                    .unwrap_or_default(),
                node.corner_radius
                    .as_ref()
                    .map(|radius| format!(" 圆角 {radius}"))
                    .unwrap_or_default(),
                node.font_size
                    .map(|size| format!(" 字号 {size}"))
                    .unwrap_or_default(),
                node.font_id
                    .as_ref()
                    .map(|font| format!(" 字体 {font}"))
                    .unwrap_or_default(),
                node.stroke
                    .as_ref()
                    .map(|stroke| format!(
                        " 描边 {stroke}{}{}{}{}{}",
                        node.stroke_width
                            .map(|width| format!(" {width}px"))
                            .unwrap_or_default(),
                        node.stroke_align
                            .as_ref()
                            .map(|align| format!(" {align}"))
                            .unwrap_or_default(),
                        node.stroke_cap
                            .as_ref()
                            .map(|cap| format!(" {cap}"))
                            .unwrap_or_default(),
                        node.stroke_join
                            .as_ref()
                            .map(|join| format!(" {join}"))
                            .unwrap_or_default(),
                        node.stroke_dash
                            .as_ref()
                            .map(|dash| format!(" {dash}"))
                            .unwrap_or_default()
                    ))
                    .unwrap_or_default()
            )
        })
        .collect::<Vec<_>>()
        .join("；");
    let omitted = if ctx.omissions.is_empty() {
        String::new()
    } else {
        format!(
            " 上下文省略：{}。不要把省略说成页面里没有这些内容，也不要修改没有点名的属性。",
            ctx.omissions.join(" ")
        )
    };
    format!(
        "当前页「{page_name}」。目标页「{target_name}」。选中：{selection}。图层：{layers}{omitted}"
    )
}

pub fn answer_design_question(latest: &str, items: &[TurnItem], ctx: &DesignContext) -> String {
    let prior_users = items
        .iter()
        .filter_map(|item| match item {
            TurnItem::UserMessage { text, .. } if text != latest => Some(text.as_str()),
            _ => None,
        })
        .collect::<Vec<_>>();
    let prior_assistants = items
        .iter()
        .filter_map(|item| match item {
            TurnItem::AgentMessage { text, .. } => Some(text.as_str()),
            TurnItem::Plan { text, .. } => Some(text.as_str()),
            TurnItem::FunctionCallOutput { output, .. } => Some(output.as_str()),
            TurnItem::McpToolCall {
                result: Some(result),
                ..
            } => result.get("summary").and_then(Value::as_str),
            _ => None,
        })
        .collect::<Vec<_>>();
    let mentioned = ctx.nodes.iter().find(|node| {
        latest.contains(node.name.as_str())
            || (latest.contains("按钮") && node.name.contains("按钮"))
            || (latest.contains("标题") && (node.name.contains("标题") || node.kind == "text"))
    });
    let about = if let Some(node) = mentioned {
        format!(
            "提到的图层是「{}」，类型 {}{}{}{}{}{}{}{}。",
            node.name,
            localized_kind(&node.kind),
            node.text
                .as_ref()
                .map(|text| format!("，文字「{text}」"))
                .unwrap_or_default(),
            node.fill
                .as_ref()
                .map(|fill| format!("，填充 {fill}"))
                .unwrap_or_default(),
            node.opacity
                .map(|opacity| format!("，不透明度 {opacity}"))
                .unwrap_or_default(),
            node.corner_radius
                .as_ref()
                .map(|radius| format!("，圆角 {radius}"))
                .unwrap_or_default(),
            node.font_size
                .map(|size| format!("，字号 {size}"))
                .unwrap_or_default(),
            node.font_id
                .as_ref()
                .map(|font| format!("，字体 {font}"))
                .unwrap_or_default(),
            node.stroke
                .as_ref()
                .map(|stroke| format!(
                    "，描边 {stroke}{}{}{}{}{}",
                    node.stroke_width
                        .map(|width| format!(" {width}px"))
                        .unwrap_or_default(),
                    node.stroke_align
                        .as_ref()
                        .map(|align| format!(" {align}"))
                        .unwrap_or_default(),
                    node.stroke_cap
                        .as_ref()
                        .map(|cap| format!(" {cap}"))
                        .unwrap_or_default(),
                    node.stroke_join
                        .as_ref()
                        .map(|join| format!(" {join}"))
                        .unwrap_or_default(),
                    node.stroke_dash
                        .as_ref()
                        .map(|dash| format!(" {dash}"))
                        .unwrap_or_default()
                ))
                .unwrap_or_default()
        )
    } else {
        "当前上下文里没有和这句话同名的图层。".into()
    };
    let earlier = if prior_users.is_empty() {
        "这是这次会话的第一句。".into()
    } else {
        format!("之前你说过：{}。", prior_users.join(" / "))
    };
    let said = if prior_assistants.is_empty() {
        String::new()
    } else {
        format!("助手说过：{}。", prior_assistants.join(" / "))
    };
    format!(
        "{earlier}{said}{} {about}这只讨论设计，不写代码。",
        design_context_text(ctx)
    )
}

/// Full session transcript for OpenAI Chat Completions. Tool results use the
/// MCP tool-call id, and the preceding assistant message carries `tool_calls`.
pub fn openai_messages(system: &str, items: &[TurnItem]) -> Vec<Value> {
    let mut messages = vec![json_object([
        ("role", Value::String("system".into())),
        ("content", Value::String(system.to_string())),
    ])];
    let mut index = 0;
    let mut pending_plan = String::new();
    while index < items.len() {
        match &items[index] {
            TurnItem::ContextCompaction { summary, .. } => {
                messages.push(json_object([
                    ("role", Value::String("user".into())),
                    (
                        "content",
                        Value::String(format!("更早的对话摘要：\n{summary}")),
                    ),
                ]));
                index += 1;
            }
            TurnItem::UserMessage { text, .. } => {
                messages.push(json_object([
                    ("role", Value::String("user".into())),
                    ("content", Value::String(text.clone())),
                ]));
                index += 1;
            }
            TurnItem::Plan { text, .. } => {
                pending_plan = text.clone();
                index += 1;
            }
            TurnItem::AgentMessage { text, .. } => {
                let calls = tool_calls_after(items, index + 1);
                let content = join_plan(&pending_plan, text);
                pending_plan.clear();
                if calls.is_empty() {
                    messages.push(json_object([
                        ("role", Value::String("assistant".into())),
                        ("content", Value::String(content)),
                    ]));
                    index += 1;
                } else {
                    let tool_calls = calls
                        .iter()
                        .map(|&(id, tool, arguments, _, _)| {
                            openai_tool_call_value(id, tool, arguments)
                        })
                        .collect::<Vec<_>>();
                    messages.push(json_object([
                        ("role", Value::String("assistant".into())),
                        ("content", Value::String(content)),
                        ("tool_calls", Value::Array(tool_calls)),
                    ]));
                    for &(id, tool, _, result, error) in &calls {
                        messages.push(json_object([
                            ("role", Value::String("tool".into())),
                            ("tool_call_id", Value::String(id.to_string())),
                            (
                                "content",
                                Value::String(tool_result_text(items, id, tool, result, error)),
                            ),
                        ]));
                    }
                    index = calls_end(items, index + 1);
                }
            }
            TurnItem::McpToolCall {
                id,
                tool,
                arguments,
                result,
                error,
                ..
            } => {
                let content = std::mem::take(&mut pending_plan);
                messages.push(json_object([
                    ("role", Value::String("assistant".into())),
                    ("content", Value::String(content)),
                    (
                        "tool_calls",
                        Value::Array(vec![openai_tool_call_value(id, tool, arguments)]),
                    ),
                ]));
                messages.push(json_object([
                    ("role", Value::String("tool".into())),
                    ("tool_call_id", Value::String(id.clone())),
                    (
                        "content",
                        Value::String(tool_result_text(
                            items,
                            id,
                            tool,
                            result.as_ref(),
                            error.as_deref(),
                        )),
                    ),
                ]));
                index += 1;
            }
            TurnItem::FunctionCallOutput { .. } => index += 1,
        }
    }
    if !pending_plan.is_empty() {
        messages.push(json_object([
            ("role", Value::String("assistant".into())),
            ("content", Value::String(format!("计划:\n{pending_plan}"))),
        ]));
    }
    messages
}

pub fn anthropic_messages(items: &[TurnItem]) -> Vec<Value> {
    let mut messages = Vec::new();
    let mut index = 0;
    let mut pending_plan = String::new();
    while index < items.len() {
        match &items[index] {
            TurnItem::ContextCompaction { summary, .. } => {
                push_role(
                    &mut messages,
                    "user",
                    Value::String(format!("更早的对话摘要：\n{summary}")),
                );
                index += 1;
            }
            TurnItem::UserMessage { text, .. } => {
                push_role(&mut messages, "user", Value::String(text.clone()));
                index += 1;
            }
            TurnItem::Plan { text, .. } => {
                pending_plan = text.clone();
                index += 1;
            }
            TurnItem::AgentMessage { text, .. } => {
                let calls = tool_calls_after(items, index + 1);
                let mut blocks = vec![json_object([
                    ("type", Value::String("text".into())),
                    ("text", Value::String(join_plan(&pending_plan, text))),
                ])];
                pending_plan.clear();
                for &(id, tool, arguments, _, _) in &calls {
                    blocks.push(json_object([
                        ("type", Value::String("tool_use".into())),
                        ("id", Value::String(id.to_string())),
                        ("name", Value::String(tool.to_string())),
                        ("input", arguments.clone()),
                    ]));
                }
                push_role(&mut messages, "assistant", Value::Array(blocks));
                if !calls.is_empty() {
                    let results = calls
                        .iter()
                        .map(|&(id, tool, _, result, error)| {
                            json_object([
                                ("type", Value::String("tool_result".into())),
                                ("tool_use_id", Value::String(id.to_string())),
                                (
                                    "content",
                                    Value::String(tool_result_text(items, id, tool, result, error)),
                                ),
                            ])
                        })
                        .collect::<Vec<_>>();
                    push_role(&mut messages, "user", Value::Array(results));
                    index = calls_end(items, index + 1);
                } else {
                    index += 1;
                }
            }
            TurnItem::McpToolCall {
                id,
                tool,
                arguments,
                result,
                error,
                ..
            } => {
                push_role(
                    &mut messages,
                    "assistant",
                    Value::Array(vec![json_object([
                        ("type", Value::String("tool_use".into())),
                        ("id", Value::String(id.clone())),
                        ("name", Value::String(tool.clone())),
                        ("input", arguments.clone()),
                    ])]),
                );
                push_role(
                    &mut messages,
                    "user",
                    Value::Array(vec![json_object([
                        ("type", Value::String("tool_result".into())),
                        ("tool_use_id", Value::String(id.clone())),
                        (
                            "content",
                            Value::String(tool_result_text(
                                items,
                                id,
                                tool,
                                result.as_ref(),
                                error.as_deref(),
                            )),
                        ),
                    ])]),
                );
                index += 1;
            }
            TurnItem::FunctionCallOutput { .. } => index += 1,
        }
    }
    messages
}

fn join_plan(plan: &str, text: &str) -> String {
    if plan.is_empty() {
        text.to_string()
    } else {
        format!("计划:\n{plan}\n{text}")
    }
}

fn tool_calls_after<'a>(
    items: &'a [TurnItem],
    start: usize,
) -> Vec<(
    &'a str,
    &'a str,
    &'a Value,
    Option<&'a Value>,
    Option<&'a str>,
)> {
    let mut calls = Vec::new();
    for item in items.iter().skip(start) {
        match item {
            TurnItem::McpToolCall {
                id,
                tool,
                arguments,
                result,
                error,
                status,
                ..
            } if *status != crate::items::McpToolCallStatus::InProgress => {
                calls.push((
                    id.as_str(),
                    tool.as_str(),
                    arguments,
                    result.as_ref(),
                    error.as_deref(),
                ));
            }
            TurnItem::FunctionCallOutput { .. } => {}
            _ => break,
        }
    }
    calls
}

fn calls_end(items: &[TurnItem], start: usize) -> usize {
    let mut index = start;
    while index < items.len()
        && matches!(
            items[index],
            TurnItem::McpToolCall { .. } | TurnItem::FunctionCallOutput { .. }
        )
    {
        index += 1;
    }
    index
}

fn tool_result_text(
    items: &[TurnItem],
    call_id: &str,
    tool: &str,
    result: Option<&Value>,
    error: Option<&str>,
) -> String {
    if let Some(TurnItem::FunctionCallOutput { output, .. }) = items.iter().find(
        |item| matches!(item, TurnItem::FunctionCallOutput { call_id: id, .. } if id == call_id),
    ) {
        return output.clone();
    }
    if let Some(error) = error {
        return error.to_string();
    }
    result
        .map(|value| value.to_string())
        .unwrap_or_else(|| format!("{tool} 完成"))
}

fn push_role(messages: &mut Vec<Value>, role: &str, content: Value) {
    if let Some(last) = messages.last_mut() {
        if last.get("role").and_then(Value::as_str) == Some(role) {
            let previous = last
                .get_mut("content")
                .map(Value::take)
                .unwrap_or(Value::Null);
            last["content"] = merge_content(previous, content);
            return;
        }
    }
    messages.push(json_object([
        ("role", Value::String(role.to_string())),
        ("content", content),
    ]));
}

fn merge_content(previous: Value, next: Value) -> Value {
    let mut blocks = content_blocks(previous);
    blocks.extend(content_blocks(next));
    Value::Array(blocks)
}

fn content_blocks(value: Value) -> Vec<Value> {
    match value {
        Value::Array(items) => items,
        Value::String(text) => vec![json_object([
            ("type", Value::String("text".into())),
            ("text", Value::String(text)),
        ])],
        other => vec![json_object([
            ("type", Value::String("text".into())),
            ("text", Value::String(other.to_string())),
        ])],
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::items::{McpToolCallStatus, MessagePhase};

    fn sample_items() -> Vec<TurnItem> {
        vec![
            TurnItem::UserMessage {
                id: "u1".into(),
                text: "先做咖啡页".into(),
            },
            TurnItem::AgentMessage {
                id: "a1".into(),
                text: "开始生成。".into(),
                phase: MessagePhase::Commentary,
            },
            TurnItem::McpToolCall {
                id: "call_gen_1".into(),
                server: "futureox-design".into(),
                tool: "design_agent_generate".into(),
                arguments: json!({ "title": "秋日" }),
                status: McpToolCallStatus::Completed,
                result: Some(json!({ "summary": "已生成" })),
                error: None,
            },
            TurnItem::FunctionCallOutput {
                id: "out1".into(),
                call_id: "call_gen_1".into(),
                name: "design_agent_generate".into(),
                output: "{\"summary\":\"已生成\"}".into(),
            },
            TurnItem::AgentMessage {
                id: "a2".into(),
                text: "页面好了。".into(),
                phase: MessagePhase::Final,
            },
            TurnItem::UserMessage {
                id: "u2".into(),
                text: "把标题改成暖季".into(),
            },
        ]
    }

    #[test]
    fn openai_history_pairs_the_tool_call_id_and_keeps_both_user_turns() {
        let messages = openai_messages("sys", &sample_items());
        let blob = serde_json::to_string(&messages).unwrap();
        assert!(blob.contains("先做咖啡页"));
        assert!(blob.contains("把标题改成暖季"));
        assert!(blob.contains("call_gen_1"));
        let tool = messages
            .iter()
            .find(|message| message["role"] == "tool")
            .unwrap();
        assert_eq!(tool["tool_call_id"], "call_gen_1");
        assert_ne!(tool["tool_call_id"], "design_agent_generate");
        let assistant = messages
            .iter()
            .find(|message| message["tool_calls"].is_array())
            .unwrap();
        assert_eq!(assistant["tool_calls"][0]["id"], "call_gen_1");
        assert_eq!(
            assistant["tool_calls"][0]["function"]["name"],
            "design_agent_generate"
        );
    }

    #[test]
    fn anthropic_history_includes_tool_use_and_the_matching_tool_result() {
        let messages = anthropic_messages(&sample_items());
        let blob = serde_json::to_string(&messages).unwrap();
        assert!(blob.contains("先做咖啡页"));
        assert!(blob.contains("把标题改成暖季"));
        let assistant = messages
            .iter()
            .find(|message| {
                message["role"] == "assistant"
                    && message["content"].as_array().is_some_and(|blocks| {
                        blocks.iter().any(|block| block["type"] == "tool_use")
                    })
            })
            .unwrap();
        let tool_use = assistant["content"]
            .as_array()
            .unwrap()
            .iter()
            .find(|block| block["type"] == "tool_use")
            .unwrap();
        assert_eq!(tool_use["id"], "call_gen_1");
        let user = messages
            .iter()
            .find(|message| {
                message["role"] == "user"
                    && message["content"].as_array().is_some_and(|blocks| {
                        blocks.iter().any(|block| block["type"] == "tool_result")
                    })
            })
            .unwrap();
        let tool_result = user["content"]
            .as_array()
            .unwrap()
            .iter()
            .find(|block| block["type"] == "tool_result")
            .unwrap();
        assert_eq!(tool_result["tool_use_id"], "call_gen_1");
    }

    #[test]
    fn a_read_only_question_answers_without_tool_calls_even_when_it_mentions_modifying() {
        let ctx = crate::operations::DesignContext {
            current_page_id: "page-1".into(),
            target_page_id: Some("page-1".into()),
            pages: vec![crate::operations::PageRef {
                id: "page-1".into(),
                name: "Build".into(),
            }],
            nodes: vec![crate::operations::NodeRef {
                id: "board".into(),
                page_id: "page-1".into(),
                parent_id: None,
                name: "Board Beta".into(),
                kind: "frame".into(),
                x: 0.0,
                y: 0.0,
                width: 160.0,
                height: 100.0,
                text: None,
                fill: Some("#299bc0".into()),
                stroke: None,
                stroke_width: None,
                stroke_align: None,
                stroke_cap: None,
                stroke_join: None,
                stroke_dash: None,
                opacity: None,
                corner_radius: None,
                font_size: None,
                font_id: None,
            }],
            selection: vec!["board".into()],
            ..crate::operations::DesignContext::default()
        };
        let items = vec![TurnItem::UserMessage {
            id: "u1".into(),
            text: "请问 Board Beta 当前的填充色是什么？只回答，不要修改图层。".into(),
        }];
        let turn = local_turn(
            "请问 Board Beta 当前的填充色是什么？只回答，不要修改图层。",
            "",
            &items,
            &[crate::skills::SkillId::Critique],
            &ctx,
        );
        assert!(turn.tool_calls.is_empty(), "{:?}", turn.tool_calls);
        let message = turn.message.unwrap();
        assert!(message.contains("#299bc0"), "{message}");
        assert!(message.contains("Board Beta"), "{message}");
    }

    #[test]
    fn local_rules_refuse_semantic_rename_truthfully_and_localize_kinds() {
        let ctx = crate::operations::DesignContext {
            current_page_id: "page-1".into(),
            target_page_id: Some("page-1".into()),
            pages: vec![crate::operations::PageRef {
                id: "page-1".into(),
                name: "页面 1".into(),
            }],
            nodes: vec![crate::operations::NodeRef {
                id: "rect".into(),
                page_id: "page-1".into(),
                parent_id: None,
                name: "矩形".into(),
                kind: "rectangle".into(),
                x: 0.0,
                y: 0.0,
                width: 80.0,
                height: 40.0,
                text: None,
                fill: Some("#ff0000".into()),
                stroke: None,
                stroke_width: None,
                stroke_align: None,
                stroke_cap: None,
                stroke_join: None,
                stroke_dash: None,
                opacity: None,
                corner_radius: None,
                font_size: None,
                font_id: None,
            }],
            selection: vec!["rect".into()],
            ..crate::operations::DesignContext::default()
        };
        let prompt = "用 AI 重命名 「矩形」：根据每个图层的内容、文字与用途生成简洁语义化名称，只修改图层名称，不要改动画布上任何其他属性。";
        let items = vec![TurnItem::UserMessage {
            id: "u1".into(),
            text: prompt.into(),
        }];
        let turn = local_turn(
            prompt,
            "",
            &items,
            &[crate::skills::SkillId::DetailAdjust],
            &ctx,
        );
        assert!(turn.tool_calls.is_empty());
        let message = turn.message.unwrap();
        assert!(
            message.contains("需先在设计助手设置中配置模型连接"),
            "{message}"
        );
        assert!(!message.contains("这只讨论设计"), "{message}");
        let context = design_context_text(&ctx);
        assert!(context.contains("矩形（矩形）"), "{context}");
        assert!(!context.contains("rectangle"), "{context}");
        let answer = answer_design_question("矩形是什么颜色？", &items, &ctx);
        assert!(answer.contains("类型 矩形"), "{answer}");
        assert!(!answer.contains("rectangle"), "{answer}");
    }

    #[test]
    fn a_follow_up_design_question_uses_earlier_turns_and_the_live_canvas() {
        let ctx = crate::operations::DesignContext {
            current_page_id: "page-1".into(),
            target_page_id: Some("page-1".into()),
            pages: vec![crate::operations::PageRef {
                id: "page-1".into(),
                name: "秋日特惠".into(),
            }],
            nodes: vec![crate::operations::NodeRef {
                id: "button".into(),
                page_id: "page-1".into(),
                parent_id: None,
                name: "按钮".into(),
                kind: "rectangle".into(),
                x: 0.0,
                y: 0.0,
                width: 80.0,
                height: 32.0,
                text: None,
                fill: Some("#3459d4".into()),
                stroke: Some("#e05634".into()),
                stroke_width: Some(2.0),
                stroke_align: Some("inside".into()),
                stroke_cap: Some("round".into()),
                stroke_join: Some("miter".into()),
                stroke_dash: Some("4 2".into()),
                opacity: Some(0.5),
                corner_radius: Some("8".into()),
                font_size: Some(16.0),
                font_id: Some("sans".into()),
            }],
            selection: vec!["button".into()],
            ..crate::operations::DesignContext::default()
        };
        let items = vec![
            TurnItem::UserMessage {
                id: "u1".into(),
                text: "标题先用秋日特惠".into(),
            },
            TurnItem::AgentMessage {
                id: "a1".into(),
                text: "已把标题写成秋日特惠。".into(),
                phase: MessagePhase::Final,
            },
            TurnItem::UserMessage {
                id: "u2".into(),
                text: "这个按钮是什么颜色？".into(),
            },
        ];
        let turn = local_turn(
            "这个按钮是什么颜色？",
            "标题先用秋日特惠",
            &items,
            &[crate::skills::SkillId::Critique],
            &ctx,
        );
        assert!(turn.tool_calls.is_empty());
        let message = turn.message.unwrap();
        assert!(message.contains("标题先用秋日特惠"), "{message}");
        assert!(message.contains("已把标题写成秋日特惠"), "{message}");
        assert!(message.contains("#3459d4"), "{message}");
        assert!(message.contains("#e05634"), "{message}");
        assert!(message.contains("2px"), "{message}");
        assert!(message.contains("inside"), "{message}");
        assert!(message.contains("round"), "{message}");
        assert!(message.contains("miter"), "{message}");
        assert!(message.contains("4 2"), "{message}");
        assert!(message.contains("不透明度 0.5"), "{message}");
        assert!(message.contains("圆角 8"), "{message}");
        assert!(message.contains("字号 16"), "{message}");
        assert!(message.contains("字体 sans"), "{message}");
        assert!(message.contains("秋日特惠"), "{message}");
        let with_tool = {
            let mut items = items.clone();
            items.insert(
                2,
                TurnItem::Plan {
                    id: "p1".into(),
                    text: "先改标题，再看按钮。".into(),
                },
            );
            items.insert(
                3,
                TurnItem::McpToolCall {
                    id: "call_style_1".into(),
                    server: "design".into(),
                    tool: "design_agent_adjust".into(),
                    arguments: json!({}),
                    status: crate::items::McpToolCallStatus::Completed,
                    result: Some(json!({ "summary": "按钮填充已写成 #3459d4" })),
                    error: None,
                },
            );
            items.insert(
                4,
                TurnItem::FunctionCallOutput {
                    id: "out".into(),
                    call_id: "call_style_1".into(),
                    name: "design_agent_adjust".into(),
                    output: "按钮填充已写成 #3459d4".into(),
                },
            );
            items
        };
        let followed = local_turn(
            "这个按钮是什么颜色？",
            "标题先用秋日特惠",
            &with_tool,
            &[crate::skills::SkillId::Critique],
            &ctx,
        );
        assert!(followed.tool_calls.is_empty());
        let followed_message = followed.message.unwrap();
        assert!(
            followed_message.contains("先改标题，再看按钮"),
            "{followed_message}"
        );
        assert!(
            followed_message.contains("按钮填充已写成 #3459d4"),
            "{followed_message}"
        );
        assert!(
            !message.contains("fn ") && !message.contains("function "),
            "{message}"
        );
        let system = design_context_text(&ctx);
        assert!(
            openai_messages(&system, &with_tool)
                .iter()
                .any(|message| message["tool_call_id"] == "call_style_1")
        );
        let messages = openai_messages(&system, &items);
        let blob = serde_json::to_string(&messages).unwrap();
        assert!(
            blob.contains("标题先用秋日特惠")
                && blob.contains("这个按钮是什么颜色")
                && blob.contains("#3459d4"),
            "{blob}"
        );
    }

    #[test]
    fn tool_history_preserves_large_arguments_and_results_and_merges_roles() {
        let big_args = json!({
            "params": {
                "title": "标题".repeat(2000),
                "items": [{ "id": "a", "text": "x".repeat(1024) }]
            }
        });
        let big_result = json!({ "summary": "y".repeat(4096) });
        let big_output = format!("{{\"summary\":\"{}\"}}", "z".repeat(4096));
        let items = vec![
            TurnItem::AgentMessage {
                id: "a1".into(),
                text: "开始生成。".into(),
                phase: MessagePhase::Commentary,
            },
            TurnItem::McpToolCall {
                id: "call_big".into(),
                server: "futureox-design".into(),
                tool: "design_batch_apply".into(),
                arguments: big_args.clone(),
                status: McpToolCallStatus::Completed,
                result: Some(big_result),
                error: None,
            },
            TurnItem::FunctionCallOutput {
                id: "out_big".into(),
                call_id: "call_big".into(),
                name: "design_batch_apply".into(),
                output: big_output.clone(),
            },
            TurnItem::UserMessage {
                id: "u1".into(),
                text: "第一句".into(),
            },
            TurnItem::UserMessage {
                id: "u2".into(),
                text: "第二句".into(),
            },
        ];

        let openai = openai_messages("sys", &items);
        let assistant = openai
            .iter()
            .find(|message| message["tool_calls"].is_array())
            .unwrap();
        assert_eq!(assistant["content"], "开始生成。");
        assert_eq!(
            assistant["tool_calls"][0]["function"]["arguments"]
                .as_str()
                .unwrap(),
            big_args.to_string()
        );
        let tool = openai
            .iter()
            .find(|message| message["role"] == "tool")
            .unwrap();
        assert_eq!(tool["content"].as_str().unwrap(), big_output);

        let anthropic = anthropic_messages(&items);
        let assistant = anthropic
            .iter()
            .find(|message| {
                message["content"]
                    .as_array()
                    .is_some_and(|blocks| blocks.iter().any(|block| block["type"] == "tool_use"))
            })
            .unwrap();
        let tool_use = assistant["content"]
            .as_array()
            .unwrap()
            .iter()
            .find(|block| block["type"] == "tool_use")
            .unwrap();
        assert_eq!(tool_use["input"], big_args);
        let tool_result = anthropic
            .iter()
            .flat_map(|message| message["content"].as_array().into_iter().flatten())
            .find(|block| block["type"] == "tool_result")
            .unwrap();
        assert_eq!(tool_result["content"].as_str().unwrap(), big_output);
        let merged = anthropic.last().unwrap();
        let blocks = merged["content"].as_array().unwrap();
        assert_eq!(blocks.len(), 3);
        assert!(blocks.iter().any(|block| block["text"] == "第一句"));
        assert!(blocks.iter().any(|block| block["text"] == "第二句"));
    }
}
