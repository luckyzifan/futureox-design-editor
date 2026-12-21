//! Infer stack direction, spacing and padding from child geometry.
//! Container thresholds bound padding; oversized children stay outside the flow.

use crate::scene::{Document, Node};
use serde::{Deserialize, Serialize};

pub const LOOSE_SPACING: f64 = 200.;
pub const DENSE_SPACING: f64 = 80.;
pub const LARGE_CONTAINER: f64 = 1000.;
pub const PAD_CAP_LARGE: f64 = 180.;
pub const PAD_CAP_SMALL: f64 = 80.;
pub const BANNER_WIDTH_HEADROOM: f64 = 125.;
pub const BANNER_HEIGHT_HEADROOM: f64 = 500.;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum InferredDirection {
    None,
    Vertical,
    Horizontal,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InferredLayout {
    pub direction: InferredDirection,
    /// Uniform spacing between children; `None` when children are not
    /// uniformly spaced (no stack inferred).
    pub gap: Option<f64>,
    pub padding: [f64; 4],
    pub banner_children: Vec<String>,
    pub flow_order: Vec<String>,
}

pub fn padding_cap(container_extent: f64) -> f64 {
    if container_extent > LARGE_CONTAINER {
        PAD_CAP_LARGE
    } else {
        PAD_CAP_SMALL
    }
}

fn metrics(node: &Node) -> (f64, f64, f64, f64) {
    let [a, b, c, d, tx, ty] = node.transform.0;
    let x = tx + 0f64.min(a * node.width) + 0f64.min(c * node.height);
    let y = ty + 0f64.min(b * node.width) + 0f64.min(d * node.height);
    let w = a.abs() * node.width + c.abs() * node.height;
    let h = b.abs() * node.width + d.abs() * node.height;
    (x, y, w, h)
}

/// Infer stack parameters from a static frame.  Returns `direction: None`
/// with no gap when the children are not arranged in a stack.
pub fn infer(doc: &Document, frame_id: &str) -> InferredLayout {
    let mut out = InferredLayout {
        direction: InferredDirection::None,
        gap: None,
        padding: [0.; 4],
        banner_children: Vec::new(),
        flow_order: Vec::new(),
    };
    let Some(frame) = doc.nodes.get(frame_id) else {
        return out;
    };
    let children: Vec<&Node> = frame
        .children
        .iter()
        .filter_map(|id| doc.nodes.get(id))
        .filter(|n| n.visible && !n.sizing_value().absolute)
        .collect();
    if children.len() < 2 {
        return out;
    }

    let boxes: Vec<_> = children.iter().map(|n| metrics(n)).collect();
    // Children are measured in the parent's local basis, including after Scale.
    let (fw, fh) = (frame.width, frame.height);

    // Column/row test: compare along both axes with the spacing-class
    // thresholds (@600: 200 loose baseline; @608: 80 dense cutoff).
    // boxes are (x, y, w, h); axis helpers pick main/cross components.
    let get = |b: (f64, f64, f64, f64), axis: usize| -> f64 {
        match axis {
            0 => b.0,
            _ => b.1,
        }
    };
    let extent = |b: (f64, f64, f64, f64), axis: usize| -> f64 {
        match axis {
            0 => b.2,
            _ => b.3,
        }
    };
    let axis_gap = |indices: &[usize], axis: usize, cross: usize| -> Option<f64> {
        if indices.len() < 2 {
            return None;
        }
        let mut items: Vec<_> = indices.iter().map(|&i| boxes[i]).collect();
        items.sort_by(|a, b| {
            get(*a, axis)
                .partial_cmp(&get(*b, axis))
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        let mut gaps = Vec::new();
        for w in items.windows(2) {
            let (a, b) = (w[0], w[1]);
            let gap = get(b, axis) - (get(a, axis) + extent(a, axis));
            if gap < -1e-6 {
                return None; // overlapping along this axis
            }
            if gap > LOOSE_SPACING {
                return None; // Too loose to infer a stack.
            }
            gaps.push(gap);
        }
        // Cross axis: spans must start near the same origin (a column/row,
        // not a diagonal or 2D arrangement).
        let starts: Vec<f64> = items.iter().map(|b| get(*b, cross)).collect();
        let spread = starts.iter().cloned().fold(f64::NEG_INFINITY, f64::max)
            - starts.iter().cloned().fold(f64::INFINITY, f64::min);
        if spread > DENSE_SPACING {
            return None;
        }
        // Uniformity: gaps within the dense threshold of each other.
        let first = gaps[0];
        if gaps.iter().any(|g| (g - first).abs() > DENSE_SPACING) {
            return None;
        }
        Some(first.max(0.))
    };

    // First test all children as normal flow items so non-overlapping cards
    // (e.g. narrow Tag + wide Heading + medium CTA) stay in a single stack.
    let all_indices: Vec<usize> = (0..boxes.len()).collect();
    let mut flow = all_indices;
    let mut v = axis_gap(&flow, 1, 0);
    let mut h = axis_gap(&flow, 0, 1);

    // Only peel out a banner/backdrop child as absolute when the full set does
    // not already form a clean non-overlapping stack and the candidate actually
    // overlaps siblings in 2D (acting as a backdrop or overlay).
    if v.is_none() && h.is_none() {
        let overlaps_2d = |a: (f64, f64, f64, f64), b: (f64, f64, f64, f64)| -> bool {
            let ox = (a.0 + a.2).min(b.0 + b.2) - a.0.max(b.0);
            let oy = (a.1 + a.3).min(b.1 + b.3) - a.1.max(b.1);
            ox > 1e-3 && oy > 1e-3
        };
        let covers = |outer: (f64, f64, f64, f64), inner: (f64, f64, f64, f64)| -> bool {
            outer.0 <= inner.0 + 0.5
                && outer.1 <= inner.1 + 0.5
                && outer.0 + outer.2 >= inner.0 + inner.2 - 0.5
                && outer.1 + outer.3 >= inner.1 + inner.3 - 0.5
                && (outer.2 > inner.2 + 0.5 || outer.3 > inner.3 + 0.5)
        };
        // Step 1: peel out true backdrops that cover every other sibling first
        // so normal wide children sitting on top of a card background stay in flow.
        let mut non_backdrop: Vec<usize> = Vec::new();
        let mut backdrop_banners: Vec<String> = Vec::new();
        for (i, &b) in boxes.iter().enumerate() {
            let is_backdrop = boxes.len() >= 3
                && boxes
                    .iter()
                    .enumerate()
                    .all(|(j, &other)| j == i || covers(b, other));
            if is_backdrop {
                backdrop_banners.push(children[i].id.clone());
            } else {
                non_backdrop.push(i);
            }
        }
        if !backdrop_banners.is_empty() && non_backdrop.len() >= 2 {
            let cv = axis_gap(&non_backdrop, 1, 0);
            let ch = axis_gap(&non_backdrop, 0, 1);
            if cv.is_some() || ch.is_some() {
                flow = non_backdrop.clone();
                out.banner_children = backdrop_banners.clone();
                v = cv;
                h = ch;
            }
        }
        // Step 2: if remaining non-backdrop children still overlap, peel out any
        // oversized 2D-overlapping overlay child among those remaining siblings.
        if v.is_none() && h.is_none() && non_backdrop.len() >= 3 {
            let min_w = non_backdrop
                .iter()
                .map(|&i| boxes[i].2)
                .fold(f64::INFINITY, f64::min);
            let min_h = non_backdrop
                .iter()
                .map(|&i| boxes[i].3)
                .fold(f64::INFINITY, f64::min);
            let mut candidate_flow: Vec<usize> = Vec::new();
            let mut candidate_banners: Vec<String> = backdrop_banners;
            for &i in &non_backdrop {
                let b = boxes[i];
                let overlaps_sibling = non_backdrop
                    .iter()
                    .any(|&j| j != i && overlaps_2d(b, boxes[j]));
                let oversized_overlay = overlaps_sibling
                    && (b.2 > min_w + BANNER_WIDTH_HEADROOM
                        || b.3 > min_h + BANNER_HEIGHT_HEADROOM);
                if oversized_overlay {
                    candidate_banners.push(children[i].id.clone());
                } else {
                    candidate_flow.push(i);
                }
            }
            if !candidate_banners.is_empty() && candidate_flow.len() >= 2 {
                let cv = axis_gap(&candidate_flow, 1, 0);
                let ch = axis_gap(&candidate_flow, 0, 1);
                if cv.is_some() || ch.is_some() {
                    flow = candidate_flow;
                    out.banner_children = candidate_banners;
                    v = cv;
                    h = ch;
                }
            }
        }
    }
    if flow.len() < 2 {
        return out;
    }
    out.direction = match (v, h) {
        (Some(_), None) => InferredDirection::Vertical,
        (None, Some(_)) => InferredDirection::Horizontal,
        // Prefer the axis whose gaps are denser (children packed tighter).
        (Some(vg), Some(hg)) => {
            if vg <= hg {
                InferredDirection::Vertical
            } else {
                InferredDirection::Horizontal
            }
        }
        (None, None) => return out,
    };
    let axis = usize::from(out.direction == InferredDirection::Vertical);
    flow.sort_by(|&a, &b| get(boxes[a], axis).total_cmp(&get(boxes[b], axis)));
    out.flow_order = flow.iter().map(|&i| children[i].id.clone()).collect();
    out.gap = match out.direction {
        InferredDirection::Vertical => v,
        InferredDirection::Horizontal => h,
        InferredDirection::None => None,
    };

    let cap = padding_cap(if out.direction == InferredDirection::Vertical {
        fw
    } else {
        fh
    });
    let (mut x0, mut y0, mut x1, mut y1) = (
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    );
    for &i in &flow {
        let b = boxes[i];
        x0 = x0.min(b.0);
        y0 = y0.min(b.1);
        x1 = x1.max(b.0 + b.2);
        y1 = y1.max(b.1 + b.3);
    }
    // Child bounds are parent-local; the frame's world translation/scale
    // must not be subtracted from padding in that same local basis.
    out.padding = [
        y0.clamp(0., cap),
        (fw - x1).clamp(0., cap),
        (fh - y1).clamp(0., cap),
        x0.clamp(0., cap),
    ];
    out
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum InferredNode {
    Leaf {
        id: String,
    },
    Stack {
        direction: InferredDirection,
        gap: f64,
        padding: [f64; 4],
        bounds: [f64; 4],
        children: Vec<InferredNode>,
    },
}

#[derive(Clone)]
struct BoxItem {
    id: String,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

fn projection_bands(
    items: &[BoxItem],
    vertical_cut: bool,
) -> Option<(Vec<Vec<BoxItem>>, Vec<f64>)> {
    if items.len() < 2 {
        return None;
    }
    let mut sorted = items.to_vec();
    if vertical_cut {
        sorted.sort_by(|a, b| a.x.total_cmp(&b.x).then_with(|| a.y.total_cmp(&b.y)));
    } else {
        sorted.sort_by(|a, b| a.y.total_cmp(&b.y).then_with(|| a.x.total_cmp(&b.x)));
    }
    let pos = |it: &BoxItem| if vertical_cut { it.x } else { it.y };
    let end = |it: &BoxItem| {
        if vertical_cut {
            it.x + it.w
        } else {
            it.y + it.h
        }
    };

    let mut groups: Vec<Vec<BoxItem>> = Vec::new();
    let mut group_ends: Vec<f64> = Vec::new();
    let mut gaps: Vec<f64> = Vec::new();

    for item in sorted {
        let p = pos(&item);
        let e = end(&item);
        if let Some(&cur_end) = group_ends.last() {
            if p >= cur_end - 1e-3 {
                let gap = (p - cur_end).max(0.0);
                if gap > LOOSE_SPACING * 2.5 {
                    return None;
                }
                gaps.push(gap);
                groups.push(vec![item]);
                group_ends.push(e);
            } else {
                groups.last_mut().unwrap().push(item);
                let last_end = group_ends.last_mut().unwrap();
                *last_end = last_end.max(e);
            }
        } else {
            groups.push(vec![item]);
            group_ends.push(e);
        }
    }

    if groups.len() < 2 {
        return None;
    }
    Some((groups, gaps))
}

fn gap_score(gaps: &[f64]) -> (f64, f64) {
    if gaps.is_empty() {
        return (0.0, 0.0);
    }
    let mean = gaps.iter().sum::<f64>() / (gaps.len() as f64);
    let max_dev = gaps
        .iter()
        .map(|g| (g - mean).abs())
        .fold(0.0_f64, f64::max);
    (max_dev, mean)
}

fn partition_recursive(items: &[BoxItem], depth: usize) -> Option<InferredNode> {
    if items.is_empty() || depth > 6 {
        return None;
    }
    if items.len() == 1 {
        return Some(InferredNode::Leaf {
            id: items[0].id.clone(),
        });
    }
    let x0 = items.iter().map(|b| b.x).fold(f64::INFINITY, f64::min);
    let y0 = items.iter().map(|b| b.y).fold(f64::INFINITY, f64::min);
    let x1 = items
        .iter()
        .map(|b| b.x + b.w)
        .fold(f64::NEG_INFINITY, f64::max);
    let y1 = items
        .iter()
        .map(|b| b.y + b.h)
        .fold(f64::NEG_INFINITY, f64::max);
    let bounds = [x0, y0, (x1 - x0).max(1.0), (y1 - y0).max(1.0)];

    let h_bands = projection_bands(items, false); // horizontal bands => Vertical stack
    let v_cols = projection_bands(items, true); // vertical columns => Horizontal stack

    let use_vertical_stack = match (&h_bands, &v_cols) {
        (Some(_), None) => true,
        (None, Some(_)) => false,
        (Some((_, hgaps)), Some((_, vgaps))) => {
            let (h_dev, h_mean) = gap_score(hgaps);
            let (v_dev, v_mean) = gap_score(vgaps);
            // Prefer Vertical outer stack (rows of columns) unless Horizontal columns have markedly tighter uniformity.
            if v_dev + 4.0 < h_dev {
                false
            } else if h_dev + 4.0 < v_dev {
                true
            } else {
                h_mean <= v_mean * 1.5
            }
        }
        (None, None) => return None,
    };

    let (groups, gaps, direction) = if use_vertical_stack {
        let (g, gp) = h_bands?;
        (g, gp, InferredDirection::Vertical)
    } else {
        let (g, gp) = v_cols?;
        (g, gp, InferredDirection::Horizontal)
    };

    let mut children = Vec::with_capacity(groups.len());
    for group in &groups {
        children.push(partition_recursive(group, depth + 1)?);
    }
    let mean_gap = if gaps.is_empty() {
        0.0
    } else {
        (gaps.iter().sum::<f64>() / (gaps.len() as f64))
            .round()
            .max(0.0)
    };
    Some(InferredNode::Stack {
        direction,
        gap: mean_gap,
        padding: [0.0; 4],
        bounds,
        children,
    })
}

/// Recursively infer multi-level nested Horizontal/Vertical Auto-Layout stacks
/// from 2+ scattered sibling node IDs (or children of a static 2D container).
pub fn infer_hierarchy(
    doc: &Document,
    ids: &[String],
    container_size: Option<[f64; 2]>,
) -> Option<InferredNode> {
    if ids.len() < 2 || ids.len() > 256 {
        return None;
    }
    let mut items = Vec::with_capacity(ids.len());
    let mut seen = std::collections::HashSet::with_capacity(ids.len());
    for id in ids {
        if !seen.insert(id.as_str()) {
            continue;
        }
        let Some(node) = doc.nodes.get(id) else {
            continue;
        };
        if !node.visible || node.sizing_value().absolute || node.kind == "slice" {
            continue;
        }
        let (x, y, w, h) = metrics(node);
        if !x.is_finite() || !y.is_finite() || w <= 0.0 || h <= 0.0 {
            continue;
        }
        items.push(BoxItem {
            id: node.id.clone(),
            x,
            y,
            w,
            h,
        });
    }
    if items.len() < 2 {
        return None;
    }
    // Reject genuinely 2D-overlapping layers so overlapping artwork isn't pulled apart.
    for i in 0..items.len() {
        for j in (i + 1)..items.len() {
            let a = &items[i];
            let b = &items[j];
            let ox = (a.x + a.w).min(b.x + b.w) - a.x.max(b.x);
            let oy = (a.y + a.h).min(b.y + b.h) - a.y.max(b.y);
            if ox > 1.0 && oy > 1.0 {
                return None;
            }
        }
    }
    let mut root = partition_recursive(&items, 0)?;
    if let (
        Some([fw, fh]),
        InferredNode::Stack {
            direction,
            padding,
            bounds,
            ..
        },
    ) = (container_size, &mut root)
    {
        let cap = padding_cap(if *direction == InferredDirection::Vertical {
            fw
        } else {
            fh
        });
        let [x0, y0, bw, bh] = *bounds;
        let x1 = x0 + bw;
        let y1 = y0 + bh;
        *padding = [
            y0.clamp(0.0, cap).round(),
            (fw - x1).clamp(0.0, cap).round(),
            (fh - y1).clamp(0.0, cap).round(),
            x0.clamp(0.0, cap).round(),
        ];
    }
    Some(root)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::facet::sample_node;
    use std::collections::BTreeMap;

    fn doc_with(children: &[(f64, f64, f64, f64)], frame: (f64, f64, f64, f64)) -> Document {
        let mut doc = Document {
            reviews: Vec::new(),
            design_system: None,
            prototype: None,
            fd_compatibility: None,
            schema_version: 1,
            color_management: None,
            raster_profile: None,
            id: "d".into(),
            name: "d".into(),
            pages: Vec::new(),
            nodes: Default::default(),
            fonts: BTreeMap::new(),
            animations: Vec::new(),
        };
        let mut f = sample_node("f", "frame");
        f.width = frame.2;
        f.height = frame.3;
        f.transform.0[4] = frame.0;
        f.transform.0[5] = frame.1;
        for (i, (x, y, w, h)) in children.iter().enumerate() {
            let mut c = sample_node(&format!("c{i}"), "rectangle");
            c.width = *w;
            c.height = *h;
            c.transform.0[4] = *x;
            c.transform.0[5] = *y;
            f.children.push(format!("c{i}"));
            doc.nodes.insert(format!("c{i}"), c);
        }
        doc.nodes.insert("f".into(), f);
        doc.pages.push(crate::scene::Page {
            guides: vec![],
            id: "p".into(),
            name: "P".into(),
            children: vec!["f".into()],
            background: "#ffffff".into(),
            variable_modes: Default::default(),
        });
        doc
    }

    #[test]
    fn infers_vertical_stack_with_uniform_gap() {
        // Frame 300x400; children 100 wide, stacked vertically, gap 8,
        // padding 16 all around.
        // Snug frame (content 100x166 + 16 all around = 132x198).
        let doc = doc_with(
            &[
                (16., 16., 100., 50.),
                (16., 74., 100., 50.),
                (16., 132., 100., 50.),
            ],
            (0., 0., 132., 198.),
        );
        let r = infer(&doc, "f");
        assert_eq!(r.direction, InferredDirection::Vertical);
        assert!((r.gap.unwrap() - 8.).abs() < 1e-9, "gap {:?}", r.gap);
        assert!(
            r.padding.iter().all(|&p| (p - 16.).abs() < 1e-9),
            "padding {:?}",
            r.padding
        );
        assert!(r.banner_children.is_empty());
        // Loose frame: leftover space clamps to the small-container cap 80.
        let doc = doc_with(
            &[
                (16., 16., 100., 50.),
                (16., 74., 100., 50.),
                (16., 132., 100., 50.),
            ],
            (0., 0., 300., 400.),
        );
        let r = infer(&doc, "f");
        assert_eq!(r.direction, InferredDirection::Vertical);
        assert!(
            (r.padding[1] - PAD_CAP_SMALL).abs() < 1e-9,
            "right clamps to 80: {:?}",
            r.padding
        );
        assert!(
            (r.padding[2] - PAD_CAP_SMALL).abs() < 1e-9,
            "bottom clamps to 80"
        );
    }

    #[test]
    fn infers_horizontal_stack() {
        let doc = doc_with(
            &[
                (16., 16., 50., 100.),
                (74., 16., 50., 100.),
                (132., 16., 50., 100.),
            ],
            (0., 0., 400., 200.),
        );
        let r = infer(&doc, "f");
        assert_eq!(r.direction, InferredDirection::Horizontal);
        assert!((r.gap.unwrap() - 8.).abs() < 1e-9);
    }

    #[test]
    fn loose_children_do_not_infer() {
        // Gap 250 exceeds the 200 loose threshold: no stack.
        let doc = doc_with(
            &[(16., 16., 100., 50.), (16., 316., 100., 50.)],
            (0., 0., 300., 500.),
        );
        let r = infer(&doc, "f");
        assert_eq!(r.direction, InferredDirection::None);
        assert!(r.gap.is_none());
    }

    #[test]
    fn non_overlapping_vertical_card_keeps_wide_heading_in_flow() {
        // Standard 320x200 vertical card: Tag (40x24), Heading (260x40), CTA (100x36)
        // spaced 12px apart. Heading must stay in normal flow with gap = 12.
        let doc = doc_with(
            &[
                (16., 16., 40., 24.),
                (16., 52., 260., 40.),
                (16., 104., 100., 36.),
            ],
            (0., 0., 320., 200.),
        );
        let r = infer(&doc, "f");
        assert!(
            r.banner_children.is_empty(),
            "banner_children={:?}",
            r.banner_children
        );
        assert_eq!(r.direction, InferredDirection::Vertical);
        assert!((r.gap.unwrap() - 12.).abs() < 1e-9, "gap {:?}", r.gap);
        assert_eq!(r.flow_order, vec!["c0", "c1", "c2"]);
    }

    #[test]
    fn overlapping_backdrop_leaves_the_flow_while_inner_stack_infers() {
        // Full-bleed card backdrop (0,0,320,200) overlapping stacked items leaves the flow.
        let doc = doc_with(
            &[
                (0., 0., 320., 200.),
                (16., 16., 40., 24.),
                (16., 52., 260., 40.),
                (16., 104., 100., 36.),
            ],
            (0., 0., 320., 200.),
        );
        let r = infer(&doc, "f");
        assert_eq!(r.banner_children, vec!["c0".to_string()]);
        assert_eq!(r.direction, InferredDirection::Vertical);
        assert!((r.gap.unwrap() - 12.).abs() < 1e-9, "gap {:?}", r.gap);
        assert_eq!(r.flow_order, vec!["c1", "c2", "c3"]);
    }

    #[test]
    fn padding_cap_scales_with_container() {
        assert_eq!(padding_cap(999.), PAD_CAP_SMALL);
        assert_eq!(padding_cap(1001.), PAD_CAP_LARGE);
        // Large frame with 400px left margin: padding clamps to 180.
        let doc = doc_with(
            &[(400., 16., 100., 50.), (400., 74., 100., 50.)],
            (0., 0., 1200., 200.),
        );
        let r = infer(&doc, "f");
        assert!(
            (r.padding[3] - PAD_CAP_LARGE).abs() < 1e-9,
            "left {:?}",
            r.padding[3]
        );
    }

    #[test]
    fn overlapping_children_do_not_infer() {
        let doc = doc_with(
            &[(16., 16., 100., 50.), (16., 40., 100., 50.)],
            (0., 0., 300., 200.),
        );
        let r = infer(&doc, "f");
        assert_eq!(r.direction, InferredDirection::None);
    }
}
