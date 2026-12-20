use super::*;
use axum::{Router, routing::post};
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
    assert_eq!(
        parser.scanned, 4,
        "the unfinished prefix has already been scanned"
    );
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
    assert_eq!(
        attempts.load(Ordering::SeqCst),
        2,
        "must failover from bad-key to good-key"
    );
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
    run_stream_step(
        reqwest::Client::new(),
        resp_provider,
        base_req.clone(),
        Arc::new(AtomicBool::new(false)),
        std::path::PathBuf::new(),
        tx,
    )
    .await;
    let mut out1 = String::new();
    while let Some(Ok(ev)) = rx.recv().await {
        out1.push_str(&format!("{ev:?}"));
    }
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
    run_stream_step(
        reqwest::Client::new(),
        gem_provider,
        base_req,
        Arc::new(AtomicBool::new(false)),
        std::path::PathBuf::new(),
        tx2,
    )
    .await;
    let mut out2 = String::new();
    while let Some(Ok(ev)) = rx2.recv().await {
        out2.push_str(&format!("{ev:?}"));
    }
    assert!(out2.contains("Gemini OK"), "{out2}");
}

#[test]
fn typed_event_decoders_accept_escaped_strings_and_raw_arguments() {
    let openai = r#"{"choices":[{"delta":{"content":"line1\nline2 \"quoted\" 你好","tool_calls":[{"index":1,"id":"call_9","function":{"name":"design_batch_apply","arguments":"{\"params\":{\"x\":1}}"}}]},"finish_reason":"tool_calls"}],"usage":null}"#;
    let chunk: OpenAiChatChunk<'_> = serde_json::from_str(openai).unwrap();
    let choice = &chunk.choices.as_ref().unwrap()[0];
    assert_eq!(choice.finish_reason.as_deref(), Some("tool_calls"));
    let delta = choice.delta.as_ref().unwrap();
    assert_eq!(
        delta.content.as_deref(),
        Some("line1\nline2 \"quoted\" 你好")
    );
    let call = &delta.tool_calls.as_ref().unwrap()[0];
    assert_eq!(call.index, Some(1));
    assert_eq!(call.id.as_deref(), Some("call_9"));
    let function = call.function.as_ref().unwrap();
    assert_eq!(function.name.as_deref(), Some("design_batch_apply"));
    assert_eq!(
        function.arguments.as_deref(),
        Some("{\"params\":{\"x\":1}}")
    );

    let anthropic = r#"{"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\"params\":{\"x\":1}}"}}"#;
    let chunk: AnthropicChunk<'_> = serde_json::from_str(anthropic).unwrap();
    assert_eq!(chunk.kind.as_deref(), Some("content_block_delta"));
    let delta = chunk.delta.as_ref().unwrap();
    assert_eq!(delta.kind.as_deref(), Some("input_json_delta"));
    assert_eq!(
        delta.partial_json.as_deref(),
        Some("{\"params\":{\"x\":1}}")
    );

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
