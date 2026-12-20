//! Admission for Figma containers whose stored matrix cannot be inverted.
//!
//! Issue #1343's objectBoundingBox clip is not a zero-size container. The
//! mask group is stored at the normalized clip size (measured: `left-half`,
//! 0.5×1, one child) with a zero matrix. Ordinary positive singular layers
//! stay rejected.

use super::{Page, f64_of};
use crate::math::Transform;
use crate::scene::Node;
use serde::Deserialize;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SiblingBox {
    pub mask: bool,
    #[serde(default = "visible_by_default")]
    pub visible: bool,
    pub width: f64,
    pub height: f64,
    pub transform: [f64; 6],
}

fn visible_by_default() -> bool {
    true
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SingularRequest {
    pub kind: String,
    pub mask: bool,
    pub width: f64,
    pub height: f64,
    pub child_count: usize,
    pub name: String,
    pub transform: [f64; 6],
    pub parent_admitted_unit_mask: bool,
    #[serde(default)]
    pub empty_outline: bool,
    #[serde(default)]
    pub following: Vec<SiblingBox>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SingularFix {
    pub transform: [f64; 6],
    pub note: String,
    pub warning: String,
    pub role: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub empty_mask: Option<bool>,
}

pub(crate) fn singular_container_decision(request: &SingularRequest) -> Option<SingularFix> {
    if !singular(request.transform) {
        return None;
    }
    let name = display_name(&request.name);
    let matrix = matrix_text(request.transform);
    if container(&request.kind) && zero_extent(request.width, request.height) {
        let transform = identity_linear(request.transform);
        return Some(SingularFix {
            transform,
            note: format!(
                "zero-size group '{name}': original transform={matrix}; identity linear compatibility; use clipPathUnits=userSpaceOnUse in the source SVG and reimport through Figma"
            ),
            warning: format!(
                "FIG 零尺寸组「{name}」的变换不可逆；已保留节点，线性部分按单位矩阵兼容编辑，原变换已记入源元数据。若它来自 objectBoundingBox 裁剪，请将源 SVG 的 clipPathUnits 改为 userSpaceOnUse，再经 Figma 保存新副本并重新导入；原文件未修改"
            ),
            role: "zero-size",
            empty_mask: None,
        });
    }
    if container(&request.kind)
        && request.mask
        && request.child_count >= 1
        && unit_box(request.width, request.height)
    {
        let size = format!("{}×{}", num(request.width), num(request.height));
        if request.empty_outline {
            // A singular outline in a collapsed container covers no pixels.
            // An alpha mask represents that coverage with an invertible
            // editing transform and retains the original child geometry.
            return Some(SingularFix {
                transform: identity_linear(request.transform),
                note: format!("empty outline mask '{name}': size={size}; original transform={matrix}; preserved as zero alpha coverage"),
                warning: format!("FIG 蒙版「{name}」的轮廓裁切为空，已保留零覆盖、子图层和源变换"),
                role: "unit-mask",
                empty_mask: Some(true),
            });
        }
        if let Some([x, y, w, h]) = object_bounds(&request.following) {
            let transform = [w, 0., 0., h, x, y];
            return Some(SingularFix {
                transform,
                note: format!(
                    "objectBoundingBox mask '{name}': size={size}; original transform={matrix}; mapped onto following object bounds x={} y={} w={} h={}; use clipPathUnits=userSpaceOnUse in the source SVG and reimport through Figma",
                    num(x),
                    num(y),
                    num(w),
                    num(h)
                ),
                warning: format!(
                    "FIG 蒙版「{name}」尺寸 {size}，源变换不可逆；已按后续对象包围盒 {}×{} 映射到父坐标，原变换已记入源元数据。若裁剪位置不对，请将源 SVG 的 clipPathUnits 改为 userSpaceOnUse，再经 Figma 保存新副本并重新导入；原文件未修改",
                    num(w),
                    num(h)
                ),
                role: "unit-mask",
                empty_mask: None,
            });
        }
        return Some(SingularFix {
            transform: identity_linear(request.transform),
            note: format!(
                "objectBoundingBox mask '{name}': size={size}; original transform={matrix}; identity linear compatibility; no following object bounds; use clipPathUnits=userSpaceOnUse in the source SVG and reimport through Figma"
            ),
            warning: format!(
                "FIG 蒙版「{name}」尺寸 {size}，源变换不可逆；未找到可映射的对象包围盒，线性部分已按单位矩阵保留。请将源 SVG 的 clipPathUnits 改为 userSpaceOnUse，再经 Figma 保存新副本并重新导入；原文件未修改"
            ),
            role: "unit-mask",
            empty_mask: None,
        });
    }
    if request.parent_admitted_unit_mask && unit_box(request.width, request.height) {
        let size = format!("{}×{}", num(request.width), num(request.height));
        return Some(SingularFix {
            transform: identity_linear(request.transform),
            note: format!(
                "objectBoundingBox mask child '{name}': size={size}; original transform={matrix}; identity linear compatibility; use clipPathUnits=userSpaceOnUse in the source SVG and reimport through Figma"
            ),
            warning: format!(
                "FIG 蒙版子层「{name}」尺寸 {size}，源变换不可逆；已按单位矩阵保留该形状，原变换已记入源元数据。请将源 SVG 的 clipPathUnits 改为 userSpaceOnUse，再经 Figma 保存新副本并重新导入；原文件未修改"
            ),
            role: "mask-child",
            empty_mask: None,
        });
    }
    None
}

struct SourceGeom {
    kind: String,
    mask: bool,
    outline: bool,
    visible: bool,
    width: f64,
    height: f64,
    child_count: usize,
    name: String,
    transform: [f64; 6],
    skip: bool,
}

pub(super) fn admit(
    nodes: &mut BTreeMap<String, Node>,
    pages: &[Page],
    records: &BTreeMap<String, Value>,
) {
    // Fast path: 99.9%+ of .fig documents contain zero singular container transforms.
    // Avoid allocating two full-document BTreeMaps and cloning every node's id/kind/name.
    let mut has_singular_candidate = false;
    for (id, node) in nodes.iter() {
        if node.instance.is_some()
            || node.component.is_some()
            || node.boolean_operation.is_some()
            || !container(&node.kind)
        {
            continue;
        }
        let record = records.get(id);
        let transform = source_transform(node, record);
        if !singular(transform) {
            continue;
        }
        let (width, height) = source_size(node, record);
        if zero_extent(width, height)
            || (node.mask && !node.children.is_empty() && unit_box(width, height))
        {
            has_singular_candidate = true;
            break;
        }
    }
    if !has_singular_candidate {
        return;
    }
    let sources: BTreeMap<String, SourceGeom> = nodes
        .iter()
        .map(|(id, node)| (id.clone(), source_geom(node, records.get(id))))
        .collect();
    let mut parent_of: BTreeMap<String, String> = BTreeMap::new();
    for page in pages {
        for child in &page.children {
            parent_of.insert(child.clone(), page.id.clone());
        }
    }
    for (id, node) in nodes.iter() {
        for child in &node.children {
            parent_of.insert(child.clone(), id.clone());
        }
    }
    let mut fixes: Vec<(String, SingularFix)> = Vec::new();
    let mut unit_masks = BTreeSet::new();
    for (id, source) in &sources {
        if source.skip || !singular(source.transform) {
            continue;
        }
        let zero = container(&source.kind) && zero_extent(source.width, source.height);
        let unit = container(&source.kind)
            && source.mask
            && source.child_count >= 1
            && unit_box(source.width, source.height);
        if !zero && !unit {
            continue;
        }
        let empty_outline = source.outline && parent_of.get(id).and_then(|id| sources.get(id))
            .is_some_and(|parent| container(&parent.kind) && parent.width == 0. && parent.height == 0.);
        let following = if unit && !empty_outline {
            sibling_boxes(id, &parent_of, nodes, pages, &sources)
        } else {
            Vec::new()
        };
        let mut request = request_from(source, false, following);
        request.empty_outline = empty_outline;
        if let Some(fix) = singular_container_decision(&request) {
            if fix.role == "unit-mask" {
                unit_masks.insert(id.clone());
            }
            fixes.push((id.clone(), fix));
        }
    }
    let fixed: BTreeSet<String> = fixes.iter().map(|(id, _)| id.clone()).collect();
    for (id, source) in &sources {
        if source.skip || fixed.contains(id) {
            continue;
        }
        let Some(parent) = parent_of.get(id) else {
            continue;
        };
        if !unit_masks.contains(parent) {
            continue;
        }
        let request = request_from(source, true, Vec::new());
        if let Some(fix) = singular_container_decision(&request) {
            fixes.push((id.clone(), fix));
        }
    }
    for (id, fix) in fixes {
        let Some(node) = nodes.get_mut(&id) else {
            continue;
        };
        node.transform = Transform(fix.transform);
        if fix.empty_mask == Some(true) {
            node.mask_type = Some("alpha".into());
            node.opacity = 0.;
        }
        append_note(node, &fix.note);
    }
}

fn request_from(
    source: &SourceGeom,
    parent_admitted_unit_mask: bool,
    following: Vec<SiblingBox>,
) -> SingularRequest {
    SingularRequest {
        kind: source.kind.clone(),
        mask: source.mask,
        width: source.width,
        height: source.height,
        child_count: source.child_count,
        name: source.name.clone(),
        transform: source.transform,
        parent_admitted_unit_mask,
        empty_outline: false,
        following,
    }
}

fn source_size(node: &Node, record: Option<&Value>) -> (f64, f64) {
    record
        .and_then(|record| record.get("size"))
        .map(|size| {
            (
                f64_of(Some(size), "x").max(0.),
                f64_of(Some(size), "y").max(0.),
            )
        })
        .unwrap_or((node.width, node.height))
}

fn source_transform(node: &Node, record: Option<&Value>) -> [f64; 6] {
    record
        .and_then(|record| record.get("transform"))
        .filter(|matrix| {
            !["m00", "m01", "m10", "m11"]
                .iter()
                .all(|key| matrix.get(*key) == Some(&Value::Null))
        })
        .map(|matrix| {
            [
                f64_of(Some(matrix), "m00"),
                f64_of(Some(matrix), "m10"),
                f64_of(Some(matrix), "m01"),
                f64_of(Some(matrix), "m11"),
                f64_of(Some(matrix), "m02"),
                f64_of(Some(matrix), "m12"),
            ]
        })
        .unwrap_or(node.transform.0)
}

fn source_geom(node: &Node, record: Option<&Value>) -> SourceGeom {
    let (width, height) = source_size(node, record);
    let transform = source_transform(node, record);
    SourceGeom {
        kind: node.kind.clone(),
        mask: node.mask,
        outline: node.mask_type.as_deref() == Some("outline"),
        visible: node.visible,
        width,
        height,
        child_count: node.children.len(),
        name: node.name.clone(),
        transform,
        skip: node.instance.is_some()
            || node.component.is_some()
            || node.boolean_operation.is_some(),
    }
}

fn sibling_boxes(
    id: &str,
    parent_of: &BTreeMap<String, String>,
    nodes: &BTreeMap<String, Node>,
    pages: &[Page],
    sources: &BTreeMap<String, SourceGeom>,
) -> Vec<SiblingBox> {
    let Some(parent) = parent_of.get(id) else {
        return Vec::new();
    };
    let children = pages
        .iter()
        .find(|page| page.id == *parent)
        .map(|page| page.children.as_slice())
        .or_else(|| nodes.get(parent).map(|node| node.children.as_slice()));
    let Some(children) = children else {
        return Vec::new();
    };
    let Some(index) = children.iter().position(|child| child == id) else {
        return Vec::new();
    };
    let mut following = Vec::new();
    for sibling in &children[index + 1..] {
        let Some(source) = sources.get(sibling) else {
            continue;
        };
        following.push(SiblingBox {
            mask: source.mask,
            visible: source.visible,
            width: source.width,
            height: source.height,
            transform: source.transform,
        });
        if source.mask && source.visible {
            break;
        }
    }
    following
}

fn append_note(node: &mut Node, note: &str) {
    let mut notes: Vec<String> = node
        .bindings
        .get("figUntranslated")
        .and_then(|raw| serde_json::from_str(raw).ok())
        .unwrap_or_default();
    if notes.iter().any(|existing| existing == note) {
        return;
    }
    notes.push(note.to_string());
    node.bindings.insert(
        "figUntranslated".into(),
        serde_json::to_string(&notes).unwrap_or_else(|_| "[]".into()),
    );
}

fn object_bounds(following: &[SiblingBox]) -> Option<[f64; 4]> {
    let mut min_x = f64::INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut max_y = f64::NEG_INFINITY;
    let mut found = false;
    for sibling in following {
        if sibling.mask && sibling.visible {
            break;
        }
        if !sibling.visible {
            continue;
        }
        let (w, h) = (sibling.width, sibling.height);
        if !(w.is_finite() && h.is_finite() && w >= 0. && h >= 0.) {
            return None;
        }
        if w <= 1. && h <= 1. {
            continue;
        }
        let t = sibling.transform;
        if t.iter()
            .any(|value| !value.is_finite() || value.abs() > 1e7)
        {
            return None;
        }
        if t[1].abs() > 1e-9 || t[2].abs() > 1e-9 || t[0] <= 1e-9 || t[3] <= 1e-9 {
            return None;
        }
        for (x, y) in [(0., 0.), (w, 0.), (0., h), (w, h)] {
            let px = t[0] * x + t[2] * y + t[4];
            let py = t[1] * x + t[3] * y + t[5];
            if !px.is_finite() || !py.is_finite() {
                return None;
            }
            min_x = min_x.min(px);
            min_y = min_y.min(py);
            max_x = max_x.max(px);
            max_y = max_y.max(py);
        }
        found = true;
    }
    if !found {
        return None;
    }
    let width = max_x - min_x;
    let height = max_y - min_y;
    if !(width > 1.
        && height > 1.
        && width <= 1e7
        && height <= 1e7
        && min_x.abs() <= 1e7
        && min_y.abs() <= 1e7)
    {
        return None;
    }
    Some([min_x, min_y, width, height])
}

fn singular(transform: [f64; 6]) -> bool {
    if transform
        .iter()
        .any(|value| !value.is_finite() || value.abs() > 1e7)
    {
        return false;
    }
    let determinant = transform[0] * transform[3] - transform[1] * transform[2];
    determinant.is_finite() && determinant.abs() < 1e-9
}

fn container(kind: &str) -> bool {
    matches!(kind, "group" | "frame")
}

fn zero_extent(width: f64, height: f64) -> bool {
    width == 0. || height == 0.
}

fn unit_box(width: f64, height: f64) -> bool {
    width.is_finite()
        && height.is_finite()
        && width > 0.
        && height > 0.
        && width <= 1.
        && height <= 1.
}

fn identity_linear(source: [f64; 6]) -> [f64; 6] {
    [1., 0., 0., 1., source[4], source[5]]
}

fn display_name(name: &str) -> String {
    let cleaned: String = name.chars().filter(|c| !c.is_control()).take(80).collect();
    if cleaned.is_empty() {
        "未命名图层".into()
    } else {
        cleaned
    }
}

fn matrix_text(transform: [f64; 6]) -> String {
    format!(
        "[{},{},{},{},{},{}]",
        num(transform[0]),
        num(transform[1]),
        num(transform[2]),
        num(transform[3]),
        num(transform[4]),
        num(transform[5])
    )
}

fn num(value: f64) -> String {
    if value == 0. {
        return "0".into();
    }
    let mut text = format!("{value:.6}");
    while text.contains('.') && (text.ends_with('0') || text.ends_with('.')) {
        text.pop();
    }
    text
}
