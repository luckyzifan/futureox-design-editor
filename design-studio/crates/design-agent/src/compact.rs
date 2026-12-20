//! Session compaction adapted from Codex context compaction: when the live
//! item list passes the window, older turns become one summary item. Recent
//! user, assistant, and tool records stay verbatim so tool-call ids still pair.

use crate::items::{TurnItem, item_id};

pub const COMPACT_AT: usize = 48;
pub const KEEP_RECENT: usize = 24;

pub fn compact_session(mut items: Vec<TurnItem>) -> Vec<TurnItem> {
    while items.len() > COMPACT_AT {
        let prev_len = items.len();
        let target = prev_len.saturating_sub(KEEP_RECENT).max(2).min(prev_len);
        let Some(split) = find_compaction_split(&items, target).filter(|&s| s >= 2 && s < prev_len)
        else {
            break;
        };
        let summary = summarize(&items[..split]);
        let mut kept = Vec::with_capacity(prev_len - split + 1);
        kept.push(TurnItem::ContextCompaction {
            id: item_id(),
            summary,
        });
        kept.extend(items.into_iter().skip(split));
        items = kept;
        // Strict progress guarantee: replacing `split >= 2` items with 1 summary
        // item strictly reduces `len()`, preventing unbounded iteration.
        if items.len() >= prev_len {
            break;
        }
    }
    items
}

fn find_compaction_split(items: &[TurnItem], target: usize) -> Option<usize> {
    let upper = target.min(items.len().saturating_sub(1));
    if upper < 2 {
        return None;
    }
    // Prefer a clean turn boundary (`UserMessage`) at index >= 2 so the compaction
    // always strictly reduces total item count (even when index 0 is already a
    // `ContextCompaction` and index 1 is a `UserMessage`).
    let mut s = upper;
    while s >= 2 {
        if matches!(items[s], TurnItem::UserMessage { .. }) {
            return Some(s);
        }
        s -= 1;
    }
    // Single-turn sessions with > COMPACT_AT tool calls have no second `UserMessage`:
    // fall back to a safe intra-turn boundary (never starting kept history on a
    // `FunctionCallOutput` separated from its `McpToolCall`).
    let mut s = upper;
    while s >= 2 {
        if !matches!(items[s], TurnItem::FunctionCallOutput { .. }) {
            return Some(s);
        }
        s -= 1;
    }
    // Degenerate synthetic history containing only `FunctionCallOutput` in 2..=upper:
    // advance forward to the first non-output item or compact at `upper`.
    for idx in (upper + 1)..items.len() {
        if !matches!(items[idx], TurnItem::FunctionCallOutput { .. }) {
            return Some(idx);
        }
    }
    Some(upper)
}

fn is_foldable_readonly_tool(tool: &str, error: Option<&str>) -> bool {
    error.is_none() && matches!(tool, "design_agent_read" | "design_agent_critique")
}

fn summarize(items: &[TurnItem]) -> String {
    let mut lines: Vec<String> = Vec::with_capacity(items.len());
    let mut idx = 0;
    while idx < items.len() {
        match &items[idx] {
            TurnItem::ContextCompaction { summary, .. } => {
                lines.push(format!("更早的摘要：{summary}"));
                idx += 1;
            }
            TurnItem::UserMessage { text, .. } => {
                lines.push(format!("用户：{}", clip_str(text, 240)));
                idx += 1;
            }
            TurnItem::AgentMessage { text, .. } => {
                lines.push(format!("助手：{}", clip_str(text, 240)));
                idx += 1;
            }
            TurnItem::Plan { text, .. } => {
                lines.push(format!("计划：{}", clip_str(text, 180)));
                idx += 1;
            }
            TurnItem::McpToolCall {
                tool,
                id,
                result,
                error,
                ..
            } => {
                // Coze-style working-memory folding: collapse consecutive successful
                // read-only tool bursts (ignoring interleaved FunctionCallOutput items)
                // into one bounded line so noisy inspections do not evict earlier user intent.
                if is_foldable_readonly_tool(tool, error.as_deref()) {
                    let mut count = 1usize;
                    let mut last_id = id.as_str();
                    let mut last_brief = result
                        .as_ref()
                        .and_then(|value| value.get("summary"))
                        .and_then(|value| value.as_str())
                        .unwrap_or("完成");
                    let mut scan = idx + 1;
                    while scan < items.len() {
                        match &items[scan] {
                            TurnItem::FunctionCallOutput { .. } => {
                                scan += 1;
                            }
                            TurnItem::McpToolCall {
                                tool: next_tool,
                                id: next_id,
                                result: next_result,
                                error: next_error,
                                ..
                            } if next_tool == tool
                                && is_foldable_readonly_tool(next_tool, next_error.as_deref()) =>
                            {
                                count += 1;
                                last_id = next_id.as_str();
                                last_brief = next_result
                                    .as_ref()
                                    .and_then(|value| value.get("summary"))
                                    .and_then(|value| value.as_str())
                                    .unwrap_or("完成");
                                scan += 1;
                            }
                            _ => break,
                        }
                    }
                    if count == 1 {
                        lines.push(format!(
                            "工具 {tool}（调用 {last_id}）：{}",
                            clip_str(last_brief, 180)
                        ));
                    } else {
                        lines.push(format!(
                            "工具 {tool} × {count}（最近调用 {last_id}）：{}",
                            clip_str(last_brief, 180)
                        ));
                    }
                    idx = scan;
                } else {
                    let brief = result
                        .as_ref()
                        .and_then(|value| value.get("summary"))
                        .and_then(|value| value.as_str())
                        .unwrap_or(error.as_deref().unwrap_or("完成"));
                    lines.push(format!(
                        "工具 {tool}（调用 {id}）：{}",
                        clip_str(brief, 180)
                    ));
                    idx += 1;
                }
            }
            TurnItem::FunctionCallOutput { .. } => {
                idx += 1;
            }
        }
    }
    let mut text = lines.join("\n");
    if let Some((byte_idx, _)) = text.char_indices().nth(4000) {
        text.truncate(byte_idx);
    }
    if text.is_empty() {
        "（较早的对话没有可保留的文字）".into()
    } else {
        text
    }
}

fn clip_str(value: &str, max_chars: usize) -> &str {
    match value.char_indices().nth(max_chars) {
        Some((byte_idx, _)) => &value[..byte_idx],
        None => value,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::items::MessagePhase;

    #[test]
    fn compaction_keeps_a_summary_of_dropped_turns() {
        let mut items = Vec::new();
        for index in 0..30 {
            items.push(TurnItem::UserMessage {
                id: format!("u{index}"),
                text: format!("旧需求 {index} 咖啡海报"),
            });
            items.push(TurnItem::AgentMessage {
                id: format!("a{index}"),
                text: format!("已处理 {index}"),
                phase: MessagePhase::Final,
            });
        }
        items.push(TurnItem::UserMessage {
            id: "latest".into(),
            text: "最新：把标题改成暖季".into(),
        });
        assert!(items.len() > COMPACT_AT);
        let compacted = compact_session(items);
        assert!(compacted.len() <= COMPACT_AT, "{}", compacted.len());
        let TurnItem::ContextCompaction { summary, .. } = &compacted[0] else {
            panic!("missing summary")
        };
        assert!(summary.contains("旧需求 0"), "{summary}");
        assert!(summary.contains("咖啡海报"), "{summary}");
        assert!(compacted.iter().any(
            |item| matches!(item, TurnItem::UserMessage { text, .. } if text.contains("暖季"))
        ));
        assert!(!compacted.iter().skip(1).any(
            |item| matches!(item, TurnItem::UserMessage { text, .. } if text.contains("旧需求 0"))
        ));
    }

    #[test]
    fn issue_2633_single_turn_with_over_48_tool_calls_terminates_without_stack_overflow() {
        use crate::items::McpToolCallStatus;
        use serde_json::json;

        // Exact trigger for #2633: ContextCompaction at 0, UserMessage at 1, then >= 48 tool calls in one turn.
        let mut items = vec![
            TurnItem::ContextCompaction {
                id: "c0".into(),
                summary: "先前的摘要".into(),
            },
            TurnItem::UserMessage {
                id: "u1".into(),
                text: "批量检查 50 个图层".into(),
            },
        ];
        for i in 0..50 {
            items.push(TurnItem::McpToolCall {
                id: format!("call_{i}"),
                server: "futureox-design".into(),
                tool: "design_agent_read".into(),
                arguments: json!({ "idx": i }),
                status: McpToolCallStatus::Completed,
                result: Some(json!({ "summary": format!("读取图层 {i}") })),
                error: None,
            });
            items.push(TurnItem::FunctionCallOutput {
                id: format!("out_{i}"),
                call_id: format!("call_{i}"),
                name: "design_agent_read".into(),
                output: format!("result {i}"),
            });
        }
        assert!(items.len() > COMPACT_AT);
        let compacted = compact_session(items);
        assert!(
            compacted.len() <= COMPACT_AT,
            "compacted len={}",
            compacted.len()
        );
        assert!(matches!(compacted[0], TurnItem::ContextCompaction { .. }));
        // Must never start kept history after the compaction summary on an orphaned FunctionCallOutput.
        assert!(!matches!(
            compacted.get(1),
            Some(TurnItem::FunctionCallOutput { .. })
        ));
        let TurnItem::ContextCompaction { summary, .. } = &compacted[0] else {
            panic!("expected compaction")
        };
        assert!(summary.contains("先前的摘要"), "{summary}");
        assert!(summary.contains("批量检查 50 个图层"), "{summary}");
        assert!(summary.contains("design_agent_read ×"), "{summary}");
    }

    #[test]
    fn readonly_burst_folding_preserves_subsequent_edits_inside_summary_budget() {
        use crate::items::McpToolCallStatus;
        use serde_json::json;

        let mut items = vec![TurnItem::UserMessage {
            id: "u0".into(),
            text: "先检查画布再修改主按钮颜色".into(),
        }];
        for i in 0..45 {
            items.push(TurnItem::McpToolCall {
                id: format!("r{i}"),
                server: "futureox-design".into(),
                tool: "design_agent_read".into(),
                arguments: json!({}),
                status: McpToolCallStatus::Completed,
                result: Some(json!({ "summary": format!("巡检图层 {i}") })),
                error: None,
            });
            items.push(TurnItem::FunctionCallOutput {
                id: format!("ro{i}"),
                call_id: format!("r{i}"),
                name: "design_agent_read".into(),
                output: "ok".into(),
            });
        }
        items.push(TurnItem::McpToolCall {
            id: "edit1".into(),
            server: "futureox-design".into(),
            tool: "design_agent_style".into(),
            arguments: json!({}),
            status: McpToolCallStatus::Completed,
            result: Some(json!({ "summary": "主按钮改为 #263DF1" })),
            error: None,
        });
        items.push(TurnItem::FunctionCallOutput {
            id: "eo1".into(),
            call_id: "edit1".into(),
            name: "design_agent_style".into(),
            output: "ok".into(),
        });
        for i in 0..14 {
            items.push(TurnItem::UserMessage {
                id: format!("tail_u{i}"),
                text: format!("后续消息 {i}"),
            });
            items.push(TurnItem::AgentMessage {
                id: format!("tail_a{i}"),
                text: format!("已确认 {i}"),
                phase: MessagePhase::Final,
            });
        }
        let compacted = compact_session(items);
        let TurnItem::ContextCompaction { summary, .. } = &compacted[0] else {
            panic!("expected compaction")
        };
        assert!(summary.contains("design_agent_read × 45"), "{summary}");
        assert!(summary.contains("主按钮改为 #263DF1"), "{summary}");
        assert!(summary.chars().count() <= 4000);
    }
}
