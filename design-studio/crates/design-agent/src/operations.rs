//! Expands agent tool calls into the shared design operation methods
//! (`page.create`, `node.create`, `text.set`, `style.set`, `node.update`,
//! `selection.set`, `page.setCurrent`). The editor applies them with one
//! `batch.apply`, the same transaction the MCP operation backend executes.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;

use crate::skills::SkillId;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PageRef {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NodeRef {
    pub id: String,
    pub page_id: String,
    pub parent_id: Option<String>,
    pub name: String,
    pub kind: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub fill: Option<String>,
    /// Visible solid stroke color, when the page snapshot has one.
    #[serde(default)]
    pub stroke: Option<String>,
    /// Width of that stroke, in the node's units.
    #[serde(default)]
    pub stroke_width: Option<f64>,
    /// Stroke alignment: inside, center, or outside.
    #[serde(default)]
    pub stroke_align: Option<String>,
    /// Stroke cap: butt, round, or square.
    #[serde(default)]
    pub stroke_cap: Option<String>,
    /// Stroke join: miter, round, or bevel.
    #[serde(default)]
    pub stroke_join: Option<String>,
    /// Dash pattern of that stroke, when one is authored.
    #[serde(default)]
    pub stroke_dash: Option<String>,
    /// Layer opacity when it is not fully opaque.
    #[serde(default)]
    pub opacity: Option<f64>,
    /// Corner radius when any corner is rounded. One number when all four
    /// match, otherwise the four values separated by commas.
    #[serde(default)]
    pub corner_radius: Option<String>,
    /// Font size of a text layer, in the node's units.
    #[serde(default)]
    pub font_size: Option<f64>,
    /// Font id of a text layer, when the snapshot has one.
    #[serde(default)]
    pub font_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct DesignContext {
    pub current_page_id: String,
    #[serde(default)]
    pub target_page_id: Option<String>,
    #[serde(default)]
    pub pages: Vec<PageRef>,
    #[serde(default)]
    pub nodes: Vec<NodeRef>,
    /// Node ids the user has selected on the canvas. Empty means nothing selected.
    #[serde(default)]
    pub selection: Vec<String>,
    /// Human-readable bounds notes. Omitted layers are not the same as an empty page.
    #[serde(default)]
    pub omissions: Vec<String>,
    /// Editor document id observed when the request was built.
    #[serde(default)]
    pub document_id: String,
    /// Editor session generation observed when the request was built.
    #[serde(default)]
    pub session: u64,
    /// Editor revision observed when the request was built.
    #[serde(default)]
    pub revision: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Operation {
    pub method: String,
    pub params: Value,
}

#[derive(Debug, Clone)]
pub struct ToolExpansion {
    pub summary: String,
    pub operations: Vec<Operation>,
    pub target_page_id: String,
    pub read_only: bool,
}

pub fn expand_tool(
    name: &str,
    arguments: &Value,
    message: &str,
    ctx: &DesignContext,
) -> Result<ToolExpansion, String> {
    let target = resolve_target(message, ctx);
    match name {
        "design_agent_read" | "design_agent_critique" => Ok(ToolExpansion {
            summary: describe(name, ctx, &target),
            operations: Vec::new(),
            target_page_id: target,
            read_only: true,
        }),
        "design_agent_generate" | "design_agent_iterate" => {
            Ok(build_page(&spec_from(arguments, message)))
        }
        "design_agent_adjust" | "design_agent_style" | "design_agent_layout" => {
            if !target.is_empty() && !ctx.pages.iter().any(|page| page.id == target) {
                return Err(format!("Page {target} does not exist"));
            }
            Ok(build_adjust(name, arguments, message, ctx, &target))
        }
        other => Err(format!("unknown agent tool {other}")),
    }
}

pub fn tools_for(skills: &[SkillId]) -> Vec<&'static str> {
    let mut names = vec!["design_agent_read"];
    for skill in skills {
        let name = match skill {
            SkillId::OneClickGenerate | SkillId::Iterate => "design_agent_generate",
            SkillId::DetailAdjust => "design_agent_adjust",
            SkillId::Layout => "design_agent_layout",
            SkillId::Style => "design_agent_style",
            SkillId::Critique => "design_agent_critique",
        };
        if !names.contains(&name) {
            names.push(name);
        }
    }
    names
}

pub fn resolve_target(message: &str, ctx: &DesignContext) -> String {
    let fallback = ctx
        .target_page_id
        .clone()
        .filter(|id| !id.is_empty())
        .or_else(|| {
            let id = ctx.current_page_id.clone();
            (!id.is_empty()).then_some(id)
        })
        .unwrap_or_default();
    for page in &ctx.pages {
        if page.name.chars().count() >= 2
            && page.id != fallback
            && message.contains(page.name.as_str())
        {
            return page.id.clone();
        }
    }
    fallback
}

struct PageSpec {
    title: String,
    subtitle: String,
    features: Vec<String>,
    accent: String,
    paper: String,
}

fn spec_from(arguments: &Value, message: &str) -> PageSpec {
    let arg = |key: &str| {
        arguments
            .get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
    };
    let title = arg("title").unwrap_or_else(|| title_from(message));
    let subtitle = arg("subtitle").unwrap_or_else(|| subtitle_from(message, &title));
    let features = arguments
        .get("features")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|item| {
                    item.as_str()
                        .map(str::trim)
                        .filter(|item| !item.is_empty())
                        .map(str::to_string)
                })
                .take(3)
                .collect::<Vec<_>>()
        })
        .filter(|items| !items.is_empty())
        .unwrap_or_else(|| features_from(message));
    let (accent, paper) = palette(message, arg("accent").as_deref());
    PageSpec {
        title,
        subtitle,
        features,
        accent,
        paper,
    }
}

fn build_page(spec: &PageSpec) -> ToolExpansion {
    let page_id = new_id();
    let frame = new_id();
    let mut operations = vec![
        op(
            "page.create",
            json!({ "id": page_id, "name": clip(&spec.title, 40), "makeCurrent": true }),
        ),
        shape(
            "frame",
            &frame,
            &page_id,
            80.0,
            72.0,
            1280.0,
            900.0,
            "画板",
            &spec.paper,
            28.0,
        ),
        shape(
            "rectangle",
            &new_id(),
            &frame,
            0.0,
            0.0,
            1280.0,
            72.0,
            "导航",
            "#fffcf9",
            0.0,
        ),
    ];
    push_text(
        &mut operations,
        &frame,
        48.0,
        22.0,
        280.0,
        32.0,
        "品牌",
        "Futureox",
        16.0,
        "#3459d4",
    );
    push_text(
        &mut operations,
        &frame,
        72.0,
        140.0,
        900.0,
        88.0,
        "标题",
        &spec.title,
        56.0,
        "#1c1917",
    );
    push_text(
        &mut operations,
        &frame,
        72.0,
        244.0,
        760.0,
        72.0,
        "副标题",
        &spec.subtitle,
        22.0,
        "#746c64",
    );
    for (index, feature) in spec.features.iter().enumerate() {
        let card = new_id();
        let x = 72.0 + index as f64 * 392.0;
        operations.push(shape(
            "rectangle",
            &card,
            &frame,
            x,
            360.0,
            360.0,
            180.0,
            &format!("卖点 {}", index + 1),
            "#ffffff",
            16.0,
        ));
        let _ = card;
        push_text(
            &mut operations,
            &frame,
            x + 24.0,
            424.0,
            312.0,
            56.0,
            &format!("卖点 {} 标题", index + 1),
            feature,
            22.0,
            "#1c1917",
        );
    }
    let cta = new_id();
    operations.push(shape(
        "rectangle",
        &cta,
        &frame,
        72.0,
        600.0,
        220.0,
        52.0,
        "按钮",
        &spec.accent,
        12.0,
    ));
    let _ = cta;
    push_text(
        &mut operations,
        &frame,
        96.0,
        612.0,
        172.0,
        28.0,
        "按钮文字",
        "继续编辑",
        16.0,
        "#ffffff",
    );
    push_text(
        &mut operations,
        &frame,
        72.0,
        820.0,
        720.0,
        32.0,
        "页脚",
        "可继续用对话改这一页，或点名其他页面。",
        14.0,
        "#746c64",
    );
    operations.push(op(
        "selection.set",
        json!({ "ids": [frame], "pageId": page_id }),
    ));
    ToolExpansion {
        summary: format!("已生成页面「{}」。", spec.title),
        operations,
        target_page_id: page_id,
        read_only: false,
    }
}

fn build_adjust(
    tool: &str,
    arguments: &Value,
    message: &str,
    ctx: &DesignContext,
    target: &str,
) -> ToolExpansion {
    let nodes: Vec<&NodeRef> = ctx
        .nodes
        .iter()
        .filter(|node| target.is_empty() || node.page_id == target)
        .collect();
    let by_id: HashMap<&str, &NodeRef> = nodes
        .iter()
        .copied()
        .map(|node| (node.id.as_str(), node))
        .collect();
    let explicit = explicit_target(message, &nodes, &by_id);
    let explicit_node = match explicit {
        TargetResolution::Ambiguous(matches) => {
            return report_ambiguous_target(ctx, target, &matches);
        }
        TargetResolution::MissingReference(id) => {
            return report_missing_reference(ctx, target, &id);
        }
        TargetResolution::Unique(node) => Some(node),
        TargetResolution::None => None,
    };
    let title_node = match explicit_node {
        Some(node) if node.kind == "text" => Some(node),
        Some(node) => descendant_title(&nodes, node, &by_id),
        None => nodes.iter().copied().find(|node| {
            node.kind == "text" && (node.name == "标题" || node.name.contains("标题"))
        }),
    };
    let frame = explicit_node.or_else(|| {
        nodes
            .iter()
            .copied()
            .find(|node| node.name == "画板" || node.kind == "frame")
    });
    let requested_text = arguments
        .get("text")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_string)
        .or_else(|| title_change(message));
    // A named title that is not in the bounded context must not become an unrelated edit.
    if title_node.is_none() && (requested_text.is_some() || message.contains("标题")) {
        return report_missing_title(ctx, target);
    }
    let mut operations = Vec::new();
    if !target.is_empty() && target != ctx.current_page_id {
        operations.push(op("page.setCurrent", json!({ "id": target })));
    }
    let mut notes = Vec::new();
    if tool != "design_agent_layout" {
        if let Some(text) = requested_text.clone() {
            if let Some(node) = title_node {
                operations.push(replace_text(node, &clip(&text, 80)));
                notes.push(format!("标题改为「{text}」"));
            }
        }
    }
    if tool != "design_agent_layout" {
        if let Some(color) = arguments
            .get("fill")
            .and_then(Value::as_str)
            .and_then(normalize_color)
            .or_else(|| color_from(message))
        {
            if let Some(node) = frame {
                operations.push(op(
                    "style.set",
                    json!({ "ids": [node.id], "fills": [solid(&color)] }),
                ));
                notes.push(format!("「{}」填充改为 {color}", display_name(node)));
            }
        }
    }
    if let Some(radius) = arguments
        .get("radius")
        .and_then(Value::as_f64)
        .or_else(|| radius_from(message))
    {
        if let Some(node) = frame {
            let radius = radius.clamp(0.0, 200.0);
            operations.push(patch_radii(node, radius));
            notes.push(format!("「{}」圆角改为 {radius}", display_name(node)));
        }
    }
    if tool == "design_agent_layout" {
        for node in nodes
            .iter()
            .copied()
            .filter(|node| node.kind == "text")
            .take(4)
        {
            let y = snap(node.y) + if message.contains('松') { 16.0 } else { 0.0 };
            operations.push(op(
                "node.update",
                json!({ "ids": [node.id], "patch": { "transform": [1, 0, 0, 1, snap(node.x), y] } }),
            ));
        }
        notes.push("已按 8px 节奏调整文字位置".into());
    }
    if notes.is_empty() {
        if let Some(node) = title_node {
            if let Some(size) = node.font_size {
                operations.push(op(
                    "node.patch",
                    json!({ "ids": [node.id], "patch": { "fontSize": 64.0 }, "expected": { "fontSize": size } }),
                ));
                notes.push("没有更具体的句子，先把标题字号调到 64".into());
            }
        } else if let Some(node) = frame.filter(|_| !message.contains("标题")) {
            operations.push(patch_radii(node, 20.0));
            notes.push("没有更具体的句子，先把画板圆角调到 20".into());
        }
    }
    if let Some(node) = frame {
        operations.push(op(
            "selection.set",
            json!({ "ids": [node.id], "pageId": target }),
        ));
    }
    let page_name = ctx
        .pages
        .iter()
        .find(|page| page.id == target)
        .map(|page| page.name.as_str())
        .unwrap_or("目标页");
    let subject = explicit_node
        .or(frame)
        .map(display_name)
        .unwrap_or_else(|| page_name.to_string());
    let summary = if notes.is_empty() {
        format!("「{page_name}」上没有可改的标题或画板。")
    } else {
        format!("正在修改「{subject}」：{}", notes.join("，"))
    };
    ToolExpansion {
        summary,
        operations,
        target_page_id: target.to_string(),
        read_only: false,
    }
}

/// A unique, explicitly named layer or `(layer:<ID>)` reference wins over the
/// current selection. Duplicate names and unknown references fail closed so a
/// request can never silently edit a different layer.
enum TargetResolution<'a> {
    None,
    Unique(&'a NodeRef),
    Ambiguous(Vec<&'a NodeRef>),
    MissingReference(String),
}

const GENERIC_LAYER_NAMES: &[&str] = &[
    "画板",
    "画框",
    "标题",
    "副标题",
    "按钮",
    "按钮文字",
    "导航",
    "页脚",
    "卡片",
    "背景",
    "文字",
];

fn explicit_target<'a>(
    message: &str,
    nodes: &[&'a NodeRef],
    by_id: &HashMap<&str, &'a NodeRef>,
) -> TargetResolution<'a> {
    let ids = layer_ref_ids(message);
    if ids.len() > 1 {
        let mut matches = Vec::with_capacity(ids.len());
        for id in &ids {
            match by_id.get(id.as_str()) {
                Some(&node) => matches.push(node),
                None => return TargetResolution::MissingReference(id.clone()),
            }
        }
        return if matches.len() > 1 {
            TargetResolution::Ambiguous(matches)
        } else {
            TargetResolution::MissingReference(ids[0].clone())
        };
    }
    if let Some(id) = ids.first() {
        return match by_id.get(id.as_str()) {
            Some(&node) => TargetResolution::Unique(node),
            None => TargetResolution::MissingReference(id.clone()),
        };
    }
    let mut best_len = 0;
    let mut best: Vec<&'a NodeRef> = Vec::new();
    for node in nodes {
        let name = node.name.trim();
        // Fast reject on byte length & substring presence before UTF-8 char counting.
        if name.len() < 2 || !message.contains(name) || GENERIC_LAYER_NAMES.contains(&name) {
            continue;
        }
        let len = name.chars().count();
        if len < 2 {
            continue;
        }
        if len > best_len {
            best_len = len;
            best.clear();
            best.push(*node);
        } else if len == best_len && !best.iter().any(|item| item.id == node.id) {
            best.push(*node);
        }
    }
    match best.len() {
        0 => TargetResolution::None,
        1 => TargetResolution::Unique(best[0]),
        _ => TargetResolution::Ambiguous(best),
    }
}

fn layer_ref_ids(message: &str) -> Vec<String> {
    let mut ids: Vec<String> = Vec::new();
    let mut rest = message;
    while let Some(at) = rest.find("(layer:") {
        let after = &rest[at + "(layer:".len()..];
        let end = after.find(')').unwrap_or(after.len());
        let id = after[..end].trim();
        if !id.is_empty() && !ids.iter().any(|item| item == id) {
            ids.push(id.to_string());
        }
        rest = &after[end..];
        if !rest.is_empty() {
            rest = &rest[1..];
        } else {
            break;
        }
    }
    ids
}

fn descendant_title<'a>(
    nodes: &[&'a NodeRef],
    root: &NodeRef,
    by_id: &HashMap<&str, &'a NodeRef>,
) -> Option<&'a NodeRef> {
    nodes
        .iter()
        .copied()
        .find(|node| node.kind == "text" && is_descendant_of(node, root.id.as_str(), by_id))
}

fn is_descendant_of(node: &NodeRef, root_id: &str, by_id: &HashMap<&str, &NodeRef>) -> bool {
    let mut current = node.parent_id.as_deref();
    for _ in 0..64 {
        let Some(parent) = current else { return false };
        if parent == root_id {
            return true;
        }
        current = by_id.get(parent).and_then(|item| item.parent_id.as_deref());
    }
    false
}

/// Conservative Coze/FlowGram-style transactional patch coalescer for multi-step
/// agent turns. Collapses only provably redundant adjacent canvas operations
/// (consecutive page/selection updates and adjacent same-node unguarded
/// `node.update`/`style.set` patches) while preserving exact ordering and never
/// folding operations guarded by `expected` optimistic-concurrency checks.
pub fn coalesce_operations(ops: Vec<Operation>) -> Vec<Operation> {
    if ops.len() <= 1 {
        return ops;
    }
    let mut out: Vec<Operation> = Vec::with_capacity(ops.len());
    for next in ops {
        if let Some(prev) = out.last_mut() {
            if can_replace_previous(prev, &next) {
                *prev = next;
                continue;
            }
            if try_merge_adjacent_patch(prev, &next) {
                continue;
            }
        }
        out.push(next);
    }
    out
}

fn can_replace_previous(prev: &Operation, next: &Operation) -> bool {
    matches!(
        (prev.method.as_str(), next.method.as_str()),
        ("page.setCurrent", "page.setCurrent") | ("selection.set", "selection.set")
    )
}

fn single_target_id(params: &Value) -> Option<&str> {
    if params.get("expected").is_some() {
        return None;
    }
    let ids = params.get("ids")?.as_array()?;
    if ids.len() != 1 {
        return None;
    }
    ids[0].as_str()
}

fn try_merge_adjacent_patch(prev: &mut Operation, next: &Operation) -> bool {
    if prev.method != next.method {
        return false;
    }
    let (Some(prev_id), Some(next_id)) = (
        single_target_id(&prev.params),
        single_target_id(&next.params),
    ) else {
        return false;
    };
    if prev_id != next_id {
        return false;
    }
    match prev.method.as_str() {
        "node.update" => {
            let (Some(prev_patch), Some(next_patch)) = (
                prev.params.get_mut("patch").and_then(Value::as_object_mut),
                next.params.get("patch").and_then(Value::as_object),
            ) else {
                return false;
            };
            for (k, v) in next_patch {
                prev_patch.insert(k.clone(), v.clone());
            }
            true
        }
        "style.set" => {
            let (Some(prev_obj), Some(next_obj)) =
                (prev.params.as_object_mut(), next.params.as_object())
            else {
                return false;
            };
            for (k, v) in next_obj {
                if k != "ids" {
                    prev_obj.insert(k.clone(), v.clone());
                }
            }
            true
        }
        _ => false,
    }
}

fn display_name(node: &NodeRef) -> String {
    let name = node.name.trim();
    if name.is_empty() {
        node.kind.clone()
    } else {
        name.to_string()
    }
}

fn report_ambiguous_target(
    ctx: &DesignContext,
    target: &str,
    matches: &[&NodeRef],
) -> ToolExpansion {
    let page_name = ctx
        .pages
        .iter()
        .find(|page| page.id == target)
        .map(|page| page.name.as_str())
        .unwrap_or("目标页");
    let names = matches
        .iter()
        .map(|node| format!("「{}」", display_name(node)))
        .collect::<Vec<_>>()
        .join("、");
    let summary = format!(
        "「{page_name}」里有多个同名图层 {names}，无法确认要改哪一个。请改用图层引用（layer:<ID>）或先在画布选中目标图层。这次没有写入画布。"
    );
    ToolExpansion {
        summary,
        operations: Vec::new(),
        target_page_id: target.to_string(),
        read_only: true,
    }
}

fn report_missing_reference(ctx: &DesignContext, target: &str, id: &str) -> ToolExpansion {
    let page_name = ctx
        .pages
        .iter()
        .find(|page| page.id == target)
        .map(|page| page.name.as_str())
        .unwrap_or("目标页");
    let summary = format!(
        "引用的图层 {id} 不在「{page_name}」这次送出的有限上下文里，无法确认目标。请先在画布选中该图层或重新引用。这次没有写入画布。"
    );
    ToolExpansion {
        summary,
        operations: Vec::new(),
        target_page_id: target.to_string(),
        read_only: true,
    }
}

fn report_missing_title(ctx: &DesignContext, target: &str) -> ToolExpansion {
    let page_name = ctx
        .pages
        .iter()
        .find(|page| page.id == target)
        .map(|page| page.name.as_str())
        .unwrap_or("目标页");
    let omitted = ctx
        .omissions
        .iter()
        .filter(|item| !item.is_empty())
        .cloned()
        .collect::<Vec<_>>()
        .join("");
    let summary = if ctx.omissions.iter().any(|item| item.contains('标')) {
        format!("「{page_name}」的标题没有进入这次有限上下文，所以没有修改。{omitted}")
    } else if omitted.is_empty() {
        format!("「{page_name}」里没有可改的标题，没有改圆角或其他属性。")
    } else {
        format!("「{page_name}」的标题不在这次送出的图层里，没有改圆角或其他属性。{omitted}")
    };
    ToolExpansion {
        summary,
        operations: Vec::new(),
        target_page_id: target.to_string(),
        read_only: true,
    }
}

fn replace_text(node: &NodeRef, text: &str) -> Operation {
    let previous = node.text.clone().unwrap_or_default();
    op(
        "text.replaceRange",
        json!({
            "nodeId": node.id,
            "start": 0,
            "end": utf16_len(&previous),
            "text": text,
            "expectedText": previous,
        }),
    )
}

fn patch_radii(node: &NodeRef, radius: f64) -> Operation {
    op(
        "node.patch",
        json!({
            "ids": [node.id],
            "patch": { "radii": corner_object(radius, radius, radius, radius) },
            "expected": { "radii": radii_object(node.corner_radius.as_deref()) },
        }),
    )
}

fn corner_object(top_left: f64, top_right: f64, bottom_right: f64, bottom_left: f64) -> Value {
    json!({ "topLeft": top_left, "topRight": top_right, "bottomRight": bottom_right, "bottomLeft": bottom_left })
}

fn radii_object(value: Option<&str>) -> Value {
    let mut parts = value
        .unwrap_or("0")
        .split(',')
        .map(|part| part.trim().parse::<f64>().unwrap_or(0.0));
    let top_left = parts.next().unwrap_or(0.0);
    let top_right = parts.next().unwrap_or(top_left);
    let bottom_right = parts.next().unwrap_or(top_left);
    let bottom_left = parts.next().unwrap_or(top_left);
    corner_object(top_left, top_right, bottom_right, bottom_left)
}

fn utf16_len(value: &str) -> usize {
    value.encode_utf16().count()
}

fn describe(name: &str, ctx: &DesignContext, target: &str) -> String {
    let titles: Vec<&str> = ctx
        .nodes
        .iter()
        .filter(|node| node.page_id == target && node.kind == "text")
        .filter_map(|node| node.text.as_deref())
        .take(6)
        .collect();
    if name == "design_agent_read" {
        return format!(
            "页面 {} 个，目标页文字：{}",
            ctx.pages.len(),
            if titles.is_empty() {
                "（空）".to_string()
            } else {
                titles.join(" / ")
            }
        );
    }
    if titles.is_empty() {
        "这一页还没有文字。生成一页之后再评价。".into()
    } else {
        format!("读到「{}」。要改的话直接说改哪一句。", titles[0])
    }
}

fn push_text(
    operations: &mut Vec<Operation>,
    parent: &str,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    name: &str,
    text: &str,
    font_size: f64,
    fill: &str,
) {
    let id = new_id();
    operations.push(op("node.create", json!({
        "id": id, "kind": "text", "parentId": parent, "x": x, "y": y, "width": width, "height": height,
        "patch": { "name": name, "fills": [solid(fill)] }
    })));
    operations.push(op(
        "text.set",
        json!({ "ids": [id], "text": clip(text, 200), "fontSize": font_size }),
    ));
}

fn shape(
    kind: &str,
    id: &str,
    parent: &str,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    name: &str,
    fill: &str,
    radius: f64,
) -> Operation {
    op(
        "node.create",
        json!({
            "id": id, "kind": kind, "parentId": parent, "x": x, "y": y, "width": width, "height": height,
            "patch": { "name": name, "fills": [solid(fill)], "radii": [radius, radius, radius, radius] }
        }),
    )
}

fn op(method: &str, params: Value) -> Operation {
    Operation {
        method: method.to_string(),
        params,
    }
}

fn solid(color: &str) -> Value {
    json!({
        "id": new_id(),
        "kind": "solid",
        "color": color,
        "opacity": 1,
        "visible": true,
        "angle": 90,
        "stops": [{ "offset": 0, "color": color }, { "offset": 1, "color": color }],
        "fit": "cover",
        "blend": "normal"
    })
}

fn new_id() -> String {
    uuid::Uuid::new_v4().to_string()
}

fn snap(value: f64) -> f64 {
    (value / 8.0).round() * 8.0
}

fn clip(value: &str, max_chars: usize) -> String {
    value.trim().chars().take(max_chars).collect()
}

fn title_from(message: &str) -> String {
    field(message, &["标题", "题目", "title"])
        .or_else(|| quoted(message))
        .filter(|value| value.chars().count() <= 40)
        .unwrap_or_else(|| "新页面".into())
}

fn subtitle_from(message: &str, title: &str) -> String {
    if let Some(value) = field(message, &["副标题", "副题", "subtitle"]) {
        return clip(&value, 80);
    }
    let cleaned = message
        .replace("一键出图", "")
        .replace("生成", "")
        .replace("做一个", "")
        .replace("做个", "")
        .replace(title, "");
    let cleaned = cleaned.trim().trim_matches(|ch: char| {
        ch == '，' || ch == '。' || ch == '：' || ch == ':' || ch.is_whitespace()
    });
    if cleaned.chars().count() >= 4 {
        clip(cleaned, 80)
    } else {
        "把完整需求写在对话里，这一页可以继续改。".into()
    }
}

fn features_from(message: &str) -> Vec<String> {
    for marker in ["卖点", "功能", "要点"] {
        if let Some(index) = message.find(marker) {
            let rest = message[index + marker.len()..]
                .trim_start_matches(|ch: char| ch == '：' || ch == ':' || ch.is_whitespace());
            let items: Vec<String> = rest
                .split(|ch: char| ['、', '，', ',', '；', ';', '\n'].contains(&ch))
                .map(str::trim)
                .filter(|item| !item.is_empty() && item.chars().count() <= 16)
                .take(3)
                .map(str::to_string)
                .collect();
            if items.len() >= 2 {
                return items;
            }
        }
    }
    vec!["清晰层级".into(), "可继续修改".into(), "留在本机".into()]
}

fn field(message: &str, labels: &[&str]) -> Option<String> {
    for label in labels {
        let Some(index) = message.find(label) else {
            continue;
        };
        let rest = message[index + label.len()..]
            .trim_start_matches(|ch: char| ['：', ':', '为', '是', ' '].contains(&ch));
        let end = rest.find(['，', '。', '\n', '；']).unwrap_or(rest.len());
        let value = rest[..end].trim();
        if !value.is_empty() {
            return Some(clip(value, 80));
        }
    }
    None
}

fn quoted(message: &str) -> Option<String> {
    let pairs = [('「', '」'), ('"', '"'), ('“', '”')];
    for (open, close) in pairs {
        let Some(start) = message.find(open) else {
            continue;
        };
        let rest = &message[start + open.len_utf8()..];
        let Some(end) = rest.find(close) else {
            continue;
        };
        let value = rest[..end].trim();
        if !value.is_empty() {
            return Some(clip(value, 40));
        }
    }
    None
}

fn title_change(message: &str) -> Option<String> {
    if message.contains("标题") {
        return field(
            message,
            &[
                "标题改成",
                "标题改为",
                "标题换成",
                "标题是",
                "标题为",
                "标题：",
                "标题:",
            ],
        );
    }
    None
}

fn palette(message: &str, explicit: Option<&str>) -> (String, String) {
    if let Some(color) = explicit.and_then(normalize_color) {
        return (color, "#f6f1ea".into());
    }
    if message.contains("暖") || message.contains("咖啡") || message.contains("棕") {
        return ("#6f4e37".into(), "#f3e6d8".into());
    }
    ("#3459d4".into(), "#f6f1ea".into())
}

fn color_from(message: &str) -> Option<String> {
    if let Some(index) = message.find('#') {
        return normalize_color(&message[index..]);
    }
    const NAMED: &[(&str, &str)] = &[
        ("暖棕", "#6f4e37"),
        ("深蓝", "#3459d4"),
        ("白色", "#ffffff"),
        ("黑色", "#1c1917"),
        ("红色", "#b63a42"),
        ("绿色", "#2f6b4f"),
        ("橙色", "#d97706"),
        ("米色", "#f6f1ea"),
    ];
    NAMED
        .iter()
        .find(|(name, _)| message.contains(name))
        .map(|(_, color)| (*color).to_string())
}

fn normalize_color(value: &str) -> Option<String> {
    let hex = value.trim().trim_start_matches('#');
    let hex = hex
        .chars()
        .take_while(|ch| ch.is_ascii_hexdigit())
        .collect::<String>();
    if hex.len() == 6 {
        Some(format!("#{hex}"))
    } else {
        None
    }
}

fn radius_from(message: &str) -> Option<f64> {
    if !message.contains("圆角") {
        return None;
    }
    let digits: String = message
        .chars()
        .skip_while(|ch| !ch.is_ascii_digit())
        .take_while(|ch| ch.is_ascii_digit())
        .collect();
    digits.parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn complete_brief_becomes_a_real_page() {
        let message =
            "做一个咖啡品牌落地页，标题秋日特惠，副标题手冲咖啡本周上新，卖点：产地、烘焙、门店";
        let expanded = expand_tool(
            "design_agent_generate",
            &json!({}),
            message,
            &DesignContext::default(),
        )
        .unwrap();
        let methods: Vec<_> = expanded
            .operations
            .iter()
            .map(|op| op.method.as_str())
            .collect();
        assert!(methods.contains(&"page.create"));
        assert!(methods.contains(&"node.create"));
        assert!(methods.contains(&"text.set"));
        let texts: Vec<_> = expanded
            .operations
            .iter()
            .filter(|op| op.method == "text.set")
            .filter_map(|op| op.params.get("text").and_then(Value::as_str))
            .collect();
        assert!(texts.contains(&"秋日特惠"));
        assert!(texts.contains(&"手冲咖啡本周上新"));
        assert!(texts.contains(&"产地"));
        assert!(texts.contains(&"烘焙"));
        assert!(texts.contains(&"门店"));
    }

    #[test]
    fn adjust_defaults_to_the_target_page_and_can_name_another() {
        let home = "10000000-0000-4000-8000-000000000001";
        let settings = "10000000-0000-4000-8000-000000000002";
        let title = "10000000-0000-4000-8000-000000000003";
        let ctx = DesignContext {
            current_page_id: home.into(),
            target_page_id: Some(home.into()),
            pages: vec![
                PageRef {
                    id: home.into(),
                    name: "首页".into(),
                },
                PageRef {
                    id: settings.into(),
                    name: "设置".into(),
                },
            ],
            nodes: vec![NodeRef {
                id: title.into(),
                page_id: settings.into(),
                parent_id: None,
                name: "标题".into(),
                kind: "text".into(),
                x: 0.0,
                y: 0.0,
                width: 100.0,
                height: 40.0,
                text: Some("旧标题".into()),
                fill: None,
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
            selection: Vec::new(),
            ..DesignContext::default()
        };
        let expanded = expand_tool(
            "design_agent_adjust",
            &json!({}),
            "把设置页的标题改成账户",
            &ctx,
        )
        .unwrap();
        assert_eq!(expanded.target_page_id, settings);
        assert_eq!(expanded.operations[0].method, "page.setCurrent");
        let text = expanded
            .operations
            .iter()
            .find(|op| op.method == "text.replaceRange")
            .unwrap();
        assert_eq!(text.params["text"], "账户");
        assert_eq!(text.params["expectedText"], "旧标题");
        assert_eq!(text.params["nodeId"], title);
        assert_eq!(text.params["start"], 0);
        assert_eq!(text.params["end"], 3);
    }

    #[test]
    fn a_missing_target_page_is_rejected() {
        let ctx = DesignContext {
            current_page_id: "page-1".into(),
            target_page_id: Some("missing-page".into()),
            pages: vec![PageRef {
                id: "page-1".into(),
                name: "当前".into(),
            }],
            ..DesignContext::default()
        };
        let error = expand_tool(
            "design_agent_adjust",
            &json!({}),
            "细节调整：把标题改成 QA_NEW_TITLE",
            &ctx,
        )
        .unwrap_err();
        assert!(error.contains("missing-page"), "{error}");
        assert!(error.contains("does not exist"), "{error}");
    }

    #[test]
    fn a_title_outside_the_bounded_context_does_not_change_frame_radius() {
        let ctx = DesignContext {
            current_page_id: "page-2".into(),
            target_page_id: Some("page-2".into()),
            pages: vec![PageRef {
                id: "page-2".into(),
                name: "Target QA".into(),
            }],
            nodes: vec![NodeRef {
                id: "frame".into(),
                page_id: "page-2".into(),
                parent_id: None,
                name: "画板".into(),
                kind: "frame".into(),
                x: 0.0,
                y: 0.0,
                width: 100.0,
                height: 80.0,
                text: None,
                fill: None,
                stroke: None,
                stroke_width: None,
                stroke_align: None,
                stroke_cap: None,
                stroke_join: None,
                stroke_dash: None,
                opacity: None,
                corner_radius: Some("4".into()),
                font_size: None,
                font_id: None,
            }],
            omissions: vec![
                "目标页的标题没有全部进入这次上下文。被省略不等于页面里没有标题。".into(),
            ],
            ..DesignContext::default()
        };
        let expanded = expand_tool(
            "design_agent_adjust",
            &json!({}),
            "细节调整：把标题改成 QA_NEW_TITLE",
            &ctx,
        )
        .unwrap();
        assert!(expanded.operations.is_empty(), "{:?}", expanded.operations);
        assert!(expanded.summary.contains("标题"), "{}", expanded.summary);
        assert!(
            expanded.summary.contains("没有修改"),
            "{}",
            expanded.summary
        );
        assert!(
            !expanded.summary.contains("圆角改为"),
            "{}",
            expanded.summary
        );
    }

    fn frame(id: &str, name: &str, page: &str, fill: &str) -> NodeRef {
        NodeRef {
            id: id.into(),
            page_id: page.into(),
            parent_id: None,
            name: name.into(),
            kind: "frame".into(),
            x: 0.0,
            y: 0.0,
            width: 160.0,
            height: 100.0,
            text: None,
            fill: Some(fill.into()),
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
        }
    }

    fn named_frame_context(names: &[(&str, &str)]) -> DesignContext {
        // snapshotContext emits the selected node before the rest of the page.
        let mut ordered = names.iter().copied().collect::<Vec<_>>();
        if let Some(index) = ordered.iter().position(|(id, _)| *id == "beta") {
            let selected = ordered.remove(index);
            ordered.insert(0, selected);
        }
        DesignContext {
            current_page_id: "page-qa".into(),
            target_page_id: Some("page-qa".into()),
            pages: vec![PageRef {
                id: "page-qa".into(),
                name: "QA".into(),
            }],
            nodes: ordered
                .iter()
                .map(|(id, name)| frame(id, name, "page-qa", "#299bc0"))
                .collect(),
            selection: vec!["beta".into()],
            ..DesignContext::default()
        }
    }

    #[test]
    fn an_explicit_unique_layer_name_wins_over_the_current_selection() {
        let ctx = named_frame_context(&[("alpha", "Alpha QA"), ("beta", "Beta QA")]);
        let expanded = expand_tool(
            "design_agent_adjust",
            &json!({}),
            "把 Alpha QA 的填充颜色改成 #263DF1。",
            &ctx,
        )
        .unwrap();
        let style = expanded
            .operations
            .iter()
            .find(|op| op.method == "style.set")
            .unwrap();
        assert_eq!(style.params["ids"], json!(["alpha"]));
        assert!(
            expanded.summary.contains("Alpha QA"),
            "{}",
            expanded.summary
        );
        assert!(
            !style.params["ids"]
                .as_array()
                .unwrap()
                .iter()
                .any(|id| id == "beta")
        );
        // One selection operation, still on the same target.
        let selection = expanded
            .operations
            .iter()
            .find(|op| op.method == "selection.set")
            .unwrap();
        assert_eq!(selection.params["ids"], json!(["alpha"]));
    }

    #[test]
    fn a_layer_reference_wins_over_a_same_name_lookalike_and_duplicates_fail_closed() {
        let ctx = named_frame_context(&[("alpha", "Alpha QA"), ("beta", "Beta QA")]);
        let expanded = expand_tool(
            "design_agent_adjust",
            &json!({}),
            "把 [Alpha QA](layer:alpha) 的填充颜色改成 #263DF1。",
            &ctx,
        )
        .unwrap();
        let style = expanded
            .operations
            .iter()
            .find(|op| op.method == "style.set")
            .unwrap();
        assert_eq!(style.params["ids"], json!(["alpha"]));

        let duplicate = named_frame_context(&[
            ("alpha", "Board QA"),
            ("alpha-2", "Board QA"),
            ("beta", "Beta QA"),
        ]);
        let ambiguous = expand_tool(
            "design_agent_adjust",
            &json!({}),
            "把 Board QA 的填充颜色改成 #263DF1。",
            &duplicate,
        )
        .unwrap();
        assert!(
            ambiguous.operations.is_empty(),
            "{:?}",
            ambiguous.operations
        );
        assert!(
            ambiguous.summary.contains("多个同名图层"),
            "{}",
            ambiguous.summary
        );
        assert!(
            ambiguous.summary.contains("没有写入"),
            "{}",
            ambiguous.summary
        );
    }

    #[test]
    fn an_unknown_layer_reference_fails_closed_without_writing() {
        let ctx = named_frame_context(&[("alpha", "Alpha QA"), ("beta", "Beta QA")]);
        let expanded = expand_tool(
            "design_agent_adjust",
            &json!({}),
            "把 [Missing](layer:missing) 的填充颜色改成 #263DF1。",
            &ctx,
        )
        .unwrap();
        assert!(expanded.operations.is_empty(), "{:?}", expanded.operations);
        assert!(expanded.summary.contains("missing"), "{}", expanded.summary);
        assert!(
            expanded.summary.contains("没有写入"),
            "{}",
            expanded.summary
        );
    }

    #[test]
    fn an_unnamed_fill_request_still_targets_the_selected_frame() {
        let ctx = named_frame_context(&[("alpha", "Alpha QA"), ("beta", "Beta QA")]);
        let expanded = expand_tool(
            "design_agent_adjust",
            &json!({}),
            "把当前画框的填充色改成 #E4572E",
            &ctx,
        )
        .unwrap();
        let style = expanded
            .operations
            .iter()
            .find(|op| op.method == "style.set")
            .unwrap();
        assert_eq!(style.params["ids"], json!(["beta"]));
        assert!(expanded.summary.contains("Beta QA"), "{}", expanded.summary);
    }

    #[test]
    fn coalesce_operations_folds_redundant_adjacent_ops_and_preserves_guards() {
        let fill2 = solid("#222222");
        let ops = vec![
            op("page.setCurrent", json!({ "id": "p1" })),
            op("page.setCurrent", json!({ "id": "p2" })),
            op(
                "node.update",
                json!({ "ids": ["n1"], "patch": { "x": 10.0, "opacity": 0.5 } }),
            ),
            op(
                "node.update",
                json!({ "ids": ["n1"], "patch": { "opacity": 0.9, "y": 20.0 } }),
            ),
            op(
                "style.set",
                json!({ "ids": ["n1"], "fills": [solid("#111111")] }),
            ),
            op(
                "style.set",
                json!({ "ids": ["n1"], "fills": [fill2.clone()], "opacity": 0.8 }),
            ),
            // Guarded `expected` operations must never merge.
            op(
                "node.patch",
                json!({ "ids": ["n1"], "patch": { "fontSize": 32.0 }, "expected": { "fontSize": 24.0 } }),
            ),
            op(
                "node.patch",
                json!({ "ids": ["n1"], "patch": { "fontSize": 48.0 }, "expected": { "fontSize": 32.0 } }),
            ),
            op("selection.set", json!({ "ids": ["n1"], "pageId": "p2" })),
            op("selection.set", json!({ "ids": ["n2"], "pageId": "p2" })),
        ];
        let coalesced = coalesce_operations(ops);
        assert_eq!(coalesced.len(), 6);
        assert_eq!(coalesced[0].method, "page.setCurrent");
        assert_eq!(coalesced[0].params["id"], json!("p2"));
        assert_eq!(coalesced[1].method, "node.update");
        assert_eq!(
            coalesced[1].params["patch"],
            json!({ "x": 10.0, "y": 20.0, "opacity": 0.9 })
        );
        assert_eq!(coalesced[2].method, "style.set");
        assert_eq!(coalesced[2].params["fills"], json!([fill2]));
        assert_eq!(coalesced[2].params["opacity"], json!(0.8));
        assert_eq!(coalesced[3].method, "node.patch");
        assert_eq!(coalesced[4].method, "node.patch");
        assert_eq!(coalesced[5].method, "selection.set");
        assert_eq!(coalesced[5].params["ids"], json!(["n2"]));
    }

    fn make_test_node(
        id: &str,
        parent_id: Option<&str>,
        kind: &str,
        name: &str,
        text: Option<&str>,
        font_size: Option<f64>,
    ) -> NodeRef {
        NodeRef {
            id: id.into(),
            page_id: "p1".into(),
            parent_id: parent_id.map(str::to_string),
            name: name.into(),
            kind: kind.into(),
            x: 0.0,
            y: 0.0,
            width: 100.0,
            height: 40.0,
            text: text.map(str::to_string),
            fill: None,
            stroke: None,
            stroke_width: None,
            stroke_align: None,
            stroke_cap: None,
            stroke_join: None,
            stroke_dash: None,
            opacity: None,
            corner_radius: None,
            font_size,
            font_id: None,
        }
    }

    #[test]
    fn indexed_descendant_title_resolves_deep_hierarchy_fast_and_accurately() {
        let mut nodes = Vec::with_capacity(1200);
        nodes.push(make_test_node(
            "root-card",
            None,
            "frame",
            "FeatureCard",
            None,
            None,
        ));
        for i in 0..1000usize {
            nodes.push(make_test_node(
                &format!("noise-{i}"),
                None,
                "rectangle",
                &format!("Item {i}"),
                None,
                None,
            ));
        }
        let mut parent = "root-card".to_string();
        for d in 0..16usize {
            let id = format!("wrap-{d}");
            nodes.push(make_test_node(
                &id,
                Some(&parent),
                "group",
                &format!("Group {d}"),
                None,
                None,
            ));
            parent = id;
        }
        nodes.push(make_test_node(
            "deep-title",
            Some(&parent),
            "text",
            "标题",
            Some("旧标题"),
            Some(24.0),
        ));
        let ctx = DesignContext {
            current_page_id: "p1".into(),
            pages: vec![PageRef {
                id: "p1".into(),
                name: "首页".into(),
            }],
            nodes,
            ..DesignContext::default()
        };
        let expanded = expand_tool(
            "design_agent_adjust",
            &json!({}),
            "把 (layer:root-card) 的标题改成 新标题",
            &ctx,
        )
        .unwrap();
        let replace = expanded
            .operations
            .iter()
            .find(|op| op.method == "text.replaceRange")
            .unwrap();
        assert_eq!(replace.params["nodeId"], json!("deep-title"));
        assert_eq!(replace.params["text"], json!("新标题"));
    }

    #[test]
    #[ignore = "local timing comparison; not a correctness gate"]
    fn time_indexed_descendant_title_vs_linear_scan() {
        let mut nodes = Vec::with_capacity(2100);
        nodes.push(make_test_node(
            "root-card",
            None,
            "frame",
            "FeatureCard",
            None,
            None,
        ));
        // 400 sibling branches with text nodes plus 1600 other nodes, and target at end of 16-level subtree.
        for i in 0..400usize {
            let branch = format!("b-{i}");
            nodes.push(make_test_node(
                &branch,
                None,
                "frame",
                &format!("Card {i}"),
                None,
                None,
            ));
            let mid = format!("m-{i}");
            nodes.push(make_test_node(
                &mid,
                Some(&branch),
                "group",
                &format!("Mid {i}"),
                None,
                None,
            ));
            let leaf = format!("t-{i}");
            nodes.push(make_test_node(
                &leaf,
                Some(&mid),
                "text",
                &format!("Body {i}"),
                Some("text"),
                Some(14.0),
            ));
        }
        for i in 0..800usize {
            nodes.push(make_test_node(
                &format!("rect-{i}"),
                None,
                "rectangle",
                &format!("Rect {i}"),
                None,
                None,
            ));
        }
        let mut parent = "root-card".to_string();
        for d in 0..16usize {
            let id = format!("wrap-{d}");
            nodes.push(make_test_node(
                &id,
                Some(&parent),
                "group",
                &format!("Group {d}"),
                None,
                None,
            ));
            parent = id;
        }
        nodes.push(make_test_node(
            "deep-title",
            Some(&parent),
            "text",
            "标题",
            Some("旧标题"),
            Some(24.0),
        ));
        let refs: Vec<&NodeRef> = nodes.iter().collect();
        let root = refs[0];

        let linear_descendant_title = || -> Option<&NodeRef> {
            refs.iter().copied().find(|node| {
                if node.kind != "text" {
                    return false;
                }
                let mut cur = node.parent_id.as_deref();
                for _ in 0..64 {
                    let Some(p) = cur else { return false };
                    if p == root.id.as_str() {
                        return true;
                    }
                    cur = refs
                        .iter()
                        .find(|it| it.id == p)
                        .and_then(|it| it.parent_id.as_deref());
                }
                false
            })
        };
        let indexed_descendant_title = || -> Option<&NodeRef> {
            let by_id: HashMap<&str, &NodeRef> =
                refs.iter().copied().map(|n| (n.id.as_str(), n)).collect();
            descendant_title(&refs, root, &by_id)
        };
        assert_eq!(
            linear_descendant_title().map(|n| n.id.as_str()),
            Some("deep-title")
        );
        assert_eq!(
            indexed_descendant_title().map(|n| n.id.as_str()),
            Some("deep-title")
        );

        let (mut base_ms, mut cand_ms) = (Vec::new(), Vec::new());
        for round in 0..15 {
            if round % 2 == 0 {
                let t0 = std::time::Instant::now();
                for _ in 0..50 {
                    std::hint::black_box(linear_descendant_title());
                }
                base_ms.push(t0.elapsed().as_secs_f64() * 1000.0);
                let t1 = std::time::Instant::now();
                for _ in 0..50 {
                    std::hint::black_box(indexed_descendant_title());
                }
                cand_ms.push(t1.elapsed().as_secs_f64() * 1000.0);
            } else {
                let t1 = std::time::Instant::now();
                for _ in 0..50 {
                    std::hint::black_box(indexed_descendant_title());
                }
                cand_ms.push(t1.elapsed().as_secs_f64() * 1000.0);
                let t0 = std::time::Instant::now();
                for _ in 0..50 {
                    std::hint::black_box(linear_descendant_title());
                }
                base_ms.push(t0.elapsed().as_secs_f64() * 1000.0);
            }
        }
        base_ms.sort_by(f64::total_cmp);
        cand_ms.sort_by(f64::total_cmp);
        eprintln!(
            "descendant_title_2018nodes_50x: linear={:.3}ms indexed={:.3}ms speedup={:.2}x",
            base_ms[7],
            cand_ms[7],
            base_ms[7] / cand_ms[7]
        );
    }
}
