//! Session compaction adapted from Codex context compaction: when the live
//! item list passes the window, older turns become one summary item. Recent
//! user, assistant, and tool records stay verbatim so tool-call ids still pair.

use crate::items::{item_id, TurnItem};

pub const COMPACT_AT: usize = 48;
pub const KEEP_RECENT: usize = 24;

pub fn compact_session(mut items: Vec<TurnItem>) -> Vec<TurnItem> {
    while items.len() > COMPACT_AT {
        let prev_len = items.len();
        let target = prev_len.saturating_sub(KEEP_RECENT).max(2).min(prev_len);
        let Some(split) = find_compaction_split(&items, target).filter(|&s| s >= 2 && s < prev_len) else {
            break;
        };
        let summary = summarize(&items[..split]);
        let mut kept = Vec::with_capacity(prev_len - split + 1);
        kept.push(TurnItem::ContextCompaction { id: item_id(), summary });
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

fn summarize(items: &[TurnItem]) -> String {
    let mut lines = Vec::new();
    for item in items {
        match item {
            TurnItem::ContextCompaction { summary, .. } => lines.push(format!("更早的摘要：{summary}")),
            TurnItem::UserMessage { text, .. } => lines.push(format!("用户：{}", clip(text, 240))),
            TurnItem::AgentMessage { text, .. } => lines.push(format!("助手：{}", clip(text, 240))),
            TurnItem::Plan { text, .. } => lines.push(format!("计划：{}", clip(text, 180))),
            TurnItem::McpToolCall { tool, id, result, error, .. } => {
                let brief = result.as_ref().and_then(|value| value.get("summary")).and_then(|value| value.as_str()).unwrap_or(error.as_deref().unwrap_or("完成"));
                lines.push(format!("工具 {tool}（调用 {id}）：{}", clip(brief, 180)));
            }
            TurnItem::FunctionCallOutput { .. } => {}
        }
    }
    let mut text = lines.join("\n");
    if text.chars().count() > 4000 {
        text = text.chars().take(4000).collect();
    }
    if text.is_empty() { "（较早的对话没有可保留的文字）".into() } else { text }
}

fn clip(value: &str, max_chars: usize) -> String {
    value.chars().take(max_chars).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::items::MessagePhase;

    #[test]
    fn compaction_keeps_a_summary_of_dropped_turns() {
        let mut items = Vec::new();
        for index in 0..30 {
            items.push(TurnItem::UserMessage { id: format!("u{index}"), text: format!("旧需求 {index} 咖啡海报") });
            items.push(TurnItem::AgentMessage { id: format!("a{index}"), text: format!("已处理 {index}"), phase: MessagePhase::Final });
        }
        items.push(TurnItem::UserMessage { id: "latest".into(), text: "最新：把标题改成暖季".into() });
        assert!(items.len() > COMPACT_AT);
        let compacted = compact_session(items);
        assert!(compacted.len() <= COMPACT_AT, "{}", compacted.len());
        let TurnItem::ContextCompaction { summary, .. } = &compacted[0] else { panic!("missing summary") };
        assert!(summary.contains("旧需求 0"), "{summary}");
        assert!(summary.contains("咖啡海报"), "{summary}");
        assert!(compacted.iter().any(|item| matches!(item, TurnItem::UserMessage { text, .. } if text.contains("暖季"))));
        assert!(!compacted.iter().skip(1).any(|item| matches!(item, TurnItem::UserMessage { text, .. } if text.contains("旧需求 0"))));
    }

    #[test]
    fn issue_2633_single_turn_with_over_48_tool_calls_terminates_without_stack_overflow() {
        use crate::items::McpToolCallStatus;
        use serde_json::json;

        // Exact trigger for #2633: ContextCompaction at 0, UserMessage at 1, then >= 48 tool calls in one turn.
        let mut items = vec![
            TurnItem::ContextCompaction { id: "c0".into(), summary: "先前的摘要".into() },
            TurnItem::UserMessage { id: "u1".into(), text: "批量检查 50 个图层".into() },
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
        assert!(compacted.len() <= COMPACT_AT, "compacted len={}", compacted.len());
        assert!(matches!(compacted[0], TurnItem::ContextCompaction { .. }));
        // Must never start kept history after the compaction summary on an orphaned FunctionCallOutput.
        assert!(!matches!(compacted.get(1), Some(TurnItem::FunctionCallOutput { .. })));
        let TurnItem::ContextCompaction { summary, .. } = &compacted[0] else { panic!("expected compaction") };
        assert!(summary.contains("先前的摘要"), "{summary}");
        assert!(summary.contains("批量检查 50 个图层"), "{summary}");
    }
}
