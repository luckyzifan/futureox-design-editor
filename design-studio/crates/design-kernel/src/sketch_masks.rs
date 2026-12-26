//! Lower Sketch's ordered sibling masks on the private render document. The
//! authored node keeps its ID, material, placement and history in the editor.
use crate::{
    font::Fonts,
    math::Transform,
    scene::{Document, MaskChain, Node},
    sketch_fade,
};
use std::collections::HashSet;

#[derive(serde::Serialize)]
#[serde(tag = "op", rename_all = "camelCase")]
pub(crate) enum DrawChange<'a> {
    Coverage {
        id: &'a str,
        source: &'a str,
        children: &'a [String],
        mask: bool,
        visible: bool,
    },
    Group {
        id: &'a str,
        children: &'a [String],
    },
    Paint {
        id: &'a str,
    },
    Blend {
        source: &'a str,
        target: &'a str,
    },
    FadeScope {
        id: &'a str,
        paint: &'a str,
        children: &'a [String],
        slanted: bool,
    },
    Alpha {
        id: &'a str,
    },
    StrokeOverlay {
        id: &'a str,
        source: &'a str,
    },
    Children {
        id: &'a str,
        children: &'a [String],
    },
    Page {
        index: usize,
        children: &'a [String],
    },
}

pub(crate) fn group_id(id: &str) -> String {
    crate::repeat::derived_id(&format!("sketch-mask-chain/{id}"))
}

pub(crate) fn active(n: &Node) -> bool {
    n.mask
        && (n.mask_type.as_deref() == Some("shape") || n.visible || crate::sketch_fade::active(n))
}

pub(crate) fn starts(n: &Node) -> bool {
    n.mask
        && (n.mask_type.as_deref() == Some("shape")
            || ((n.visible || crate::sketch_fade::active(n)) && n.mask_chain.is_some()))
}

pub(crate) fn needs_intervals(d: &Document, ids: &[String], is_page: bool) -> bool {
    let mut first_active = false;
    for (index, id) in ids.iter().enumerate() {
        let Some(node) = d.nodes.get(id) else {
            continue;
        };
        if starts(node) {
            return true;
        }
        if active(node) {
            if is_page || index > 0 {
                return true;
            }
            first_active = true;
        } else if first_active && index > 0 && node.mask_chain == Some(MaskChain::Break) {
            return true;
        }
    }
    false
}

pub(crate) fn document_needs_resolve(d: &Document) -> bool {
    d.pages
        .iter()
        .any(|p| needs_intervals(d, &p.children, true))
        || d.nodes.values().any(|n| {
            (n.boolean_operation.is_none() && needs_intervals(d, &n.children, false))
                || (n.blend != "normal" && crate::sketch_fade::active(n))
        })
}

/// A translation of an ordinary painted leaf cannot move the stationary
/// silhouette of its Sketch clip chain. Masks and fades derived from the
/// changed ancestry, layout, replicas and optical readers keep the existing
/// whole-chain damage certificate.
pub(crate) fn stable_consumer_translation(
    doc: &Document,
    parents: &crate::render_index::Parents,
    patch: &crate::editing::DocumentPatch,
) -> bool {
    if !patch.fields.is_empty() || patch.nodes.len() != 1 {
        return false;
    }
    let Some((id, Some(next))) = patch.nodes.first_key_value() else {
        return false;
    };
    let Some(old) = doc.nodes.get(id) else {
        return false;
    };
    if !matches!(old.kind.as_str(), "vector" | "rectangle" | "ellipse")
        || !old.children.is_empty()
        || old.constraints.is_some()
        || old
            .fills
            .iter()
            .any(|paint| paint.visible && paint.kind == "image")
        || old.transform.0[..4] != next.transform.0[..4]
    {
        return false;
    }
    let mut translated = old.clone();
    translated.transform = next.transform;
    if translated != *next {
        return false;
    }
    let mut root = id.as_str();
    for at in std::iter::once(id.as_str()).chain(parents.ancestors(id)) {
        let Some(node) = doc.nodes.get(at) else {
            return false;
        };
        if node.mask
            || crate::sketch_fade::active(node)
            || node.boolean_operation.is_some()
            || node.component.is_some()
            || node.component_set
            || node.instance.is_some()
            || node.instance_origin.is_some()
            || node.repeat.is_some()
            || node.spatial.is_some()
            || node.component_key.is_some()
            || !node.bindings.is_empty()
            || !node.style_refs.is_empty()
            || !node.variable_modes.is_empty()
            || node
                .layout
                .as_ref()
                .is_some_and(|layout| layout.mode != crate::layout::Flow::None)
            || node.sizing.as_ref().is_some_and(|s| {
                s.width != crate::layout::SizeMode::Fixed
                    || s.height != crate::layout::SizeMode::Fixed
            })
            || at != id.as_str() && node.effects.iter().any(|effect| effect.visible)
        {
            return false;
        }
        root = at;
    }
    let Some(page) = doc
        .pages
        .iter()
        .find(|page| page.children.iter().any(|id| id == root))
    else {
        return false;
    };
    let mut pending: Vec<_> = page.children.iter().map(String::as_str).collect();
    while let Some(id) = pending.pop() {
        let Some(node) = doc.nodes.get(id) else {
            return false;
        };
        if node.backdrop_effect().is_some() || crate::sketch_fade::active(node) {
            return false;
        }
        pending.extend(node.children.iter().map(String::as_str));
    }
    true
}

/// A bitmap in this lowered two-sibling chain has one authoritative render
/// node. Updating its transform leaves the stationary mask and its private
/// silhouette intact. A higher mask would also have cloned this geometry.
pub(crate) fn stable_bitmap_pose(
    source: &Document,
    resolved: &Document,
    parents: &crate::render_index::Parents,
    id: &str,
    allow_vector_mask: bool,
) -> bool {
    let Some(image) = source.nodes.get(id) else {
        return false;
    };
    if image.mask
        || image.mask_chain == Some(MaskChain::Break)
        || !image.children.is_empty()
        || !image
            .fills
            .iter()
            .any(|paint| paint.visible && paint.kind == "image")
    {
        return false;
    }
    let mut ancestors = parents.ancestors(id);
    let Some(parent_id) = ancestors.next() else {
        return false;
    };
    let parent = &source.nodes[parent_id];
    if parent.kind != "group"
        || parent.mask
        || parent.children.len() != 2
        || parent.children[1] != id
        || ancestors.any(|id| source.nodes[id].mask)
    {
        return false;
    }
    let mask_id = &parent.children[0];
    let mask = &source.nodes[mask_id];
    // A plain vector is also lowered to an independent silhouette. Rotation
    // can retain it as long as the mask has no derived or effect geometry.
    let vector_mask = allow_vector_mask
        && mask.kind == "vector"
        && mask.network.is_some()
        && mask.boolean_operation.is_none()
        && mask.instance.is_none()
        && mask.effects.iter().all(|effect| !effect.visible)
        && mask.strokes.iter().all(|stroke| !stroke.visible);
    if !mask.mask
        || mask.mask_type.as_deref() != Some("shape")
        || !(mask.kind == "rectangle" || vector_mask)
        || !mask.children.is_empty()
    {
        return false;
    }
    let group_id = group_id(mask_id);
    let coverage_id = crate::repeat::derived_id(&format!(
        "sketch-coverage/{}/{mask_id}{mask_id}",
        mask_id.len()
    ));
    resolved.nodes.get(parent_id).is_some_and(|parent|
        matches!(parent.render_children(), [first, second] if first == mask_id && second == &group_id)) &&
        resolved.nodes.get(&group_id).is_some_and(|group|
            group.render_children().len() == 2 && group.render_children()[0] == coverage_id &&
            group.render_children()[1] == id) &&
        resolved.nodes.get(&coverage_id).is_some_and(|coverage| coverage.mask)
}

/// A self-contained Sketch mask owner group lowers its internal clip chains
/// purely in its local coordinate space when no descendant uses a progressive
/// opacity fade (`sketch_fade::active`) and no ancestor participates in an
/// outer mask chain. Moving the owner rigidly carries its private clip group
/// and coverage silhouettes unchanged.
pub(crate) fn stable_mask_owner_pose(
    source: &Document,
    resolved: &Document,
    parents: &crate::render_index::Parents,
    owners: &HashSet<String>,
    id: &str,
) -> bool {
    let (Some(old), Some(derived)) = (source.nodes.get(id), resolved.nodes.get(id)) else {
        return false;
    };
    if old.mask
        || sketch_fade::active(old)
        || old.boolean_operation.is_some()
        || old.render_children().is_empty()
        || !owners.contains(id)
        || derived
            .transform
            .0
            .iter()
            .zip(old.transform.0)
            .any(|(a, b)| a.to_bits() != b.to_bits())
        || derived.width.to_bits() != old.width.to_bits()
        || derived.height.to_bits() != old.height.to_bits()
    {
        return false;
    }
    if parents.ancestors(id).next().is_some() {
        if parents.ancestors(id).any(|anc| owners.contains(anc)) {
            return false;
        }
    } else if source.pages.iter().any(|page| {
        page.children.iter().any(|c| c == id)
            && page
                .children
                .iter()
                .any(|c| source.nodes.get(c).is_some_and(starts))
    }) {
        return false;
    }
    let mut stack: Vec<&str> = old.render_children().iter().map(String::as_str).collect();
    let mut seen = HashSet::new();
    while let Some(child_id) = stack.pop() {
        if !seen.insert(child_id) {
            return false;
        }
        let Some(child) = source.nodes.get(child_id) else {
            return false;
        };
        if sketch_fade::active(child) {
            return false;
        }
        stack.extend(child.render_children().iter().map(String::as_str));
    }
    true
}

/// The authored parent index cannot invalidate a private clip group. Retain
/// local edits in unrelated branches; rebuild a chain when its inputs change.
pub(crate) fn owners(d: &Document, _parents: &crate::render_index::Parents) -> HashSet<String> {
    let mut owners = HashSet::new();
    for node in d.nodes.values() {
        if crate::sketch_fade::active(node) {
            owners.insert(node.id.clone());
        }
        if node.boolean_operation.is_none() && needs_intervals(d, &node.children, false) {
            owners.insert(node.id.clone());
        }
    }
    for page in &d.pages {
        if needs_intervals(d, &page.children, true) {
            owners.extend(page.children.iter().cloned());
        }
    }
    owners
}

fn insert(d: &mut Document, node: Node, limit: usize) -> Result<String, String> {
    // Storage-mode source admission allows very large authored documents.
    // Private copies of nested silhouettes still need a finite working set.
    if d.nodes.len() >= limit {
        return Err("Sketch mask projection exceeds render node allowance".into());
    }
    crate::capacity::check_document_counts(d.nodes.len().saturating_add(1), d.pages.len())?;
    let id = node.id.clone();
    if d.nodes.contains_key(&id) {
        return Err("Sketch mask render identifier collision".into());
    }
    d.nodes.insert(id.clone(), node);
    Ok(id)
}

// The coverage is the path even for a fully transparent or hidden mask. For a
// group use its visible children's silhouettes. Resolved boolean operands have
// one path on their parent and must not be drawn a second time.
fn coverage(
    d: &mut Document,
    source: &str,
    mask: &str,
    root: bool,
    limit: usize,
    emit: &mut impl FnMut(DrawChange),
) -> Result<String, String> {
    let original = &d.nodes[source];
    let children = original.render_children().to_vec();
    let mut node = original.mask_geometry(true);
    node.id = crate::repeat::derived_id(&format!("sketch-coverage/{}/{mask}{source}", mask.len()));
    node.mask = root || original.mask;
    node.mask_type = None;
    node.mask_chain = None;
    node.boolean_operation = None;
    node.component = None;
    node.component_set = false;
    node.component_key = None;
    node.instance = None;
    node.instance_origin = None;
    node.visible |= root;
    node.children.clear();
    for child in children {
        node.children
            .push(coverage(d, &child, mask, false, limit, emit)?);
    }
    emit(DrawChange::Coverage {
        id: &node.id,
        source,
        children: &node.children,
        mask: node.mask,
        visible: node.visible,
    });
    insert(d, node, limit)
}

/// Sketch composites the visible mask paint and the geometry-clipped
/// siblings *before* applying progressive opacity. Keep all three surfaces
/// in the original parent space so no child placement is rebased or baked.
fn fade_interval(
    doc: &mut Document,
    id: &str,
    children: Vec<String>,
    fonts: &Fonts,
    limit: usize,
    slanted: bool,
) -> Result<String, String> {
    let content = &doc.nodes[id];
    let fade = content
        .sketch_fade
        .as_deref()
        .ok_or("Missing shape mask Fade")?;
    let mut gradient = crate::facet::sample_node(&sketch_fade::mask_id(id), "rectangle");
    gradient.mask = true;
    gradient.mask_type = Some("alpha".into());
    fade.apply_to_mask(doc, content, &mut gradient, fonts, slanted)?;
    gradient.transform = content.transform.concat(gradient.transform);

    let shared = children.get(1).filter(|group| {
        // Solid underpaint can fill the padded ramp box without changing
        // material coordinates. Do not fold borders, effects or blends:
        // they may extend beyond the silhouette or read another backdrop.
        content.kind == "rectangle"
            && content.children.is_empty()
            && !content.clip
            && content.network.is_none()
            && content.vector_geometry.is_none()
            && content.derived_path.is_none()
            && content.path_offset == 0.
            && slanted
            && content.corner_style.is_none()
            && content.corner_styles.is_none()
            && content.smoothing == 0.
            && content.radii == [content.radii[0]; 4]
            && content.strokes.is_empty()
            && content.effects.is_empty()
            && content.blend == "normal"
            && content.fills.len() == 1
            && content.fills[0].kind == "solid"
            && content.fills[0].blend == "normal"
            && doc.nodes[*group].children[1..].iter().all(|id| {
                let child = &doc.nodes[id];
                child.blend == "normal" && child.effects.is_empty()
            })
    });
    let mut scope = crate::facet::sample_node(&sketch_fade::interval_id(id), "group");
    scope.blend = "pass-through".into();
    // Uniform layer opacity multiplies the completed faded interval once.
    scope.opacity = content.opacity;
    let box_size = (gradient.transform, gradient.width, gradient.height);
    scope.children.push(insert(doc, gradient, limit)?);
    if let Some(group) = shared {
        // Compose the full colors under ONE silhouette. Otherwise a
        // fully opaque sibling still leaks the underpaint at AA pixels.
        let paint = doc.nodes.get_mut(id).unwrap();
        paint.radii = [0.; 4];
        (paint.transform, paint.width, paint.height) = box_size;
        let clip = doc.nodes.get_mut(group).unwrap();
        clip.children.insert(1, id.to_owned());
        let silhouette = clip.children[0].clone();
        doc.nodes
            .get_mut(&silhouette)
            .unwrap()
            .bindings
            .insert(crate::sketch_round::STENCIL.into(), "true".into());
        scope.children.push(group.clone());
    } else {
        scope.children.extend(children);
    }
    let scope_id = insert(doc, scope, limit)?;
    let paint = doc.nodes.get_mut(id).expect("mask paint");
    paint.sketch_fade = None;
    // The completed interval carries the authored uniform opacity once.
    paint.opacity = 1.;
    Ok(scope_id)
}

/// These blend operators were measured against Sketch's isolated result.
/// Burn, Dodge and Soft Light have different native color arithmetic.
pub(crate) fn interval_blend(blend: &str) -> Option<&'static str> {
    Some(match blend {
        "darken" => "Darken",
        "multiply" => "Multiply",
        "lighten" => "Lighten",
        "screen" => "Screen",
        "overlay" => "Overlay",
        "hard-light" => "HardLight",
        "difference" => "Difference",
        "exclusion" => "Exclusion",
        "hue" => "Hue",
        "saturation" => "Saturation",
        "color" => "Color",
        "luminosity" => "Luminosity",
        _ => return None,
    })
}

fn move_blend(doc: &mut Document, source: &str, target: &str, emit: &mut impl FnMut(DrawChange)) {
    let blend = std::mem::replace(
        &mut doc.nodes.get_mut(source).unwrap().blend,
        "normal".into(),
    );
    doc.nodes.get_mut(target).unwrap().blend = blend;
    emit(DrawChange::Blend { source, target });
}

fn siblings(
    d: &mut Document,
    ids: &[String],
    parent: Transform,
    limit: usize,
    fonts: Option<&Fonts>,
    emit: &mut impl FnMut(DrawChange),
) -> Result<Vec<String>, String> {
    let mut out = Vec::with_capacity(ids.len());
    let mut at = 0;
    while at < ids.len() {
        let id = &ids[at];
        at += 1;
        if !active(&d.nodes[id]) {
            out.push(id.clone());
            continue;
        }
        let begin = at;
        while at < ids.len() {
            let next = &d.nodes[&ids[at]];
            if active(next) || next.mask_chain == Some(MaskChain::Break) {
                break;
            }
            at += 1;
        }
        let shape = d.nodes[id].mask_type.as_deref() == Some("shape");
        let scope_start = out.len();
        let progressive = sketch_fade::active(&d.nodes[id]);
        let faded = shape && d.nodes[id].visible && progressive;
        let lift_mask_strokes = shape
            && at != begin
            && d.nodes[id].visible
            && d.nodes[id]
                .strokes
                .iter()
                .any(|s| crate::individual_stroke::stroke_has_ink(&d.nodes[id], s));
        let stroke_overlay_id = if lift_mask_strokes {
            let overlay_id = crate::repeat::derived_id(&format!("sketch-mask-stroke/{id}"));
            let mut overlay = d.nodes[id].clone();
            overlay.id = overlay_id.clone();
            overlay.fills.clear();
            overlay.children.clear();
            overlay.effects.clear();
            overlay.mask = false;
            overlay.mask_type = None;
            overlay.mask_chain = None;
            overlay.sketch_fade = None;
            overlay.component = None;
            overlay.component_set = false;
            overlay.component_key = None;
            overlay.instance = None;
            overlay.instance_origin = None;
            overlay.boolean_operation = None;
            Some(insert(d, overlay, limit)?)
        } else {
            None
        };
        if shape {
            // The visible paint sits below the clipped interval. Its own
            // opacity, blend, and effects apply only to this draw; when the
            // outline mask carries visible strokes and masks siblings, Sketch
            // paints the mask's strokes above the clipped siblings (#4655).
            if stroke_overlay_id.is_some() {
                d.nodes.get_mut(id).unwrap().strokes.clear();
            }
            out.push(id.clone());
        }
        if !shape || at != begin {
            let group_id = group_id(id);
            let mut group = crate::facet::sample_node(&group_id, "group");
            group.blend = "pass-through".into();
            group.children.push(if shape {
                coverage(d, id, id, true, limit, emit)?
            } else {
                id.clone()
            });
            group.children.extend_from_slice(&ids[begin..at]);
            emit(DrawChange::Group {
                id: &group_id,
                children: &group.children,
            });
            out.push(insert(d, group, limit)?);
        }
        if let Some(overlay_id) = stroke_overlay_id {
            emit(DrawChange::StrokeOverlay {
                id: &overlay_id,
                source: id,
            });
            out.push(overlay_id);
        }
        let source = d.nodes.get_mut(id).unwrap();
        source.mask_chain = None;
        if shape {
            emit(DrawChange::Paint { id });
            source.mask = false;
            source.mask_type = None;
        } else {
            // Alpha masks have no visible underpaint. Preserve the authored
            // eye toggle: forcing `visible = true` re-revealed a mask the user
            // had explicitly hidden, except when a Sketch progressive fade ramp
            // owns the mask's coverage.
            if progressive {
                source.visible = true;
            }
            emit(DrawChange::Alpha { id });
        }
        if faded {
            // A rotated ancestor puts a locally aligned mask on the same
            // fractional edges as a direct rotation. Keep all geometry local;
            // only the decision to share coverage needs the composed basis.
            let local = d.nodes[id].transform;
            let world = parent.concat(local);
            let slanted =
                local.0[1] != 0. || local.0[2] != 0. || world.0[1] != 0. || world.0[2] != 0.;
            let children = out.split_off(scope_start);
            let scope = if let Some(fonts) = fonts {
                fade_interval(d, id, children, fonts, limit, slanted)?
            } else {
                // The SVG adapter owns the original paint and geometry.
                // Send it the same interval, without duplicating that data.
                let mut scope = crate::facet::sample_node(&sketch_fade::interval_id(id), "group");
                scope.children = children;
                emit(DrawChange::FadeScope {
                    id: &scope.id,
                    paint: id,
                    children: &scope.children,
                    slanted,
                });
                insert(d, scope, limit)?
            };
            // A mask's blend applies to the completed interval, against
            // the real backdrop, after progressive opacity. A single
            // blended sibling instead interacts with the mask underpaint.
            if interval_blend(&d.nodes[id].blend).is_some() {
                move_blend(d, id, &scope, emit);
            } else if d.nodes[id].blend == "normal"
                && let [sibling] = &ids[begin..at]
                && interval_blend(&d.nodes[sibling].blend).is_some()
            {
                d.nodes.get_mut(&scope).unwrap().blend = "normal".into();
                move_blend(d, sibling, &group_id(id), emit);
            }
            out.push(scope);
        } else if !shape && progressive && interval_blend(&d.nodes[id].blend).is_some() {
            move_blend(d, id, &group_id(id), emit);
        }
    }
    Ok(out)
}

pub(crate) fn resolve(d: &mut Document, fonts: &crate::font::Fonts) -> Result<(), String> {
    // Reuse the compositor's ordinary alpha masks for the complete layer,
    // including its interior strokes and clipped children. Only the private
    // render graph gains IDs. The user's layer remains the selection root.
    let ids: Vec<_> = d
        .nodes
        .values()
        .filter(|n| sketch_fade::active(n) && !(n.mask && n.mask_type.as_deref() == Some("shape")))
        .map(|n| n.id.clone())
        .collect();
    let limit = d
        .nodes
        .len()
        .saturating_add((crate::capacity::memory_budget_bytes() / 4096) as usize);
    resolve_intervals(d, Some(fonts), &mut |_| {})?;
    for id in ids {
        let mut content = d.nodes[&id].clone();
        let fade = content.sketch_fade.take().unwrap();
        let mask_id = crate::sketch_fade::mask_id(&id);
        let mut mask = crate::facet::sample_node(&mask_id, "rectangle");
        mask.mask = true;
        mask.mask_type = Some("alpha".into());
        fade.apply_to_mask(d, &content, &mut mask, fonts, false)?;
        let mut group = crate::facet::sample_node(&id, "group");
        // A faded alpha mask still masks its original sibling interval.
        // Only the new internal gradient is the mask of the wrapper itself.
        group.mask = content.mask;
        group.mask_type = content.mask_type.take();
        content.mask = false;
        group.name = content.name.clone();
        group.locked = content.locked;
        group.width = content.width;
        group.height = content.height;
        group.visible = content.visible;
        // Uniform opacity applies on top of the progressive ramp. Preserve
        // the authored value on the wrapper, not on the inner content.
        group.opacity = content.opacity;
        // A backdrop effect (on the node or any Sketch descendant) must read the
        // actual preceding siblings. The passthrough mask interpolates the result
        // with the original target (#5149).
        let has_backdrop = content.backdrop_effect().is_some() || d.node_passes_backdrop(&content);
        if interval_blend(&content.blend).is_some() && !has_backdrop {
            group.blend = std::mem::replace(&mut content.blend, "normal".into());
        } else if has_backdrop || content.blend != "normal" {
            group.blend = "pass-through".into();
        }
        group.transform = content.transform;
        content.transform = Default::default();
        content.opacity = 1.;
        content.id = crate::sketch_fade::content_id(&id);
        if let Some(metadata) = d
            .design_system
            .as_mut()
            .and_then(|s| s.sketch_containers.get_mut("nodeMetadata"))
            .and_then(serde_json::Value::as_object_mut)
            && let Some(source) = metadata.get(&id).cloned()
        {
            metadata.insert(content.id.clone(), source);
        }
        group.children.push(insert(d, mask, limit)?);
        group.children.push(insert(d, content, limit)?);
        d.nodes.insert(id, group);
    }
    Ok(())
}

#[cfg(target_arch = "wasm32")]
pub(crate) fn resolve_with(
    d: &mut Document,
    emit: &mut impl FnMut(DrawChange),
) -> Result<(), String> {
    resolve_intervals(d, None, emit)
}

fn resolve_intervals(
    d: &mut Document,
    fonts: Option<&Fonts>,
    emit: &mut impl FnMut(DrawChange),
) -> Result<(), String> {
    // Post-order matters when the silhouette itself is a group with a mask.
    fn visit(
        d: &mut Document,
        ids: &[String],
        parent: Transform,
        limit: usize,
        fonts: Option<&Fonts>,
        emit: &mut impl FnMut(DrawChange),
    ) -> Result<(), String> {
        for id in ids {
            let n = &d.nodes[id];
            if n.render_children().is_empty() || n.boolean_operation.is_some() {
                continue;
            }
            let placement = parent.concat(n.transform);
            let children = n.children.clone();
            visit(d, &children, placement, limit, fonts, emit)?;
            if needs_intervals(d, &children, false) {
                let resolved = siblings(d, &children, placement, limit, fonts, emit)?;
                emit(DrawChange::Children {
                    id,
                    children: &resolved,
                });
                d.nodes.get_mut(id).unwrap().children = resolved;
            }
        }
        Ok(())
    }
    let limit = d
        .nodes
        .len()
        .saturating_add((crate::capacity::memory_budget_bytes() / 4096) as usize);
    for i in 0..d.pages.len() {
        let roots = d.pages[i].children.clone();
        visit(d, &roots, Transform::default(), limit, fonts, emit)?;
        if needs_intervals(d, &roots, true) {
            d.pages[i].children = siblings(d, &roots, Transform::default(), limit, fonts, emit)?;
            emit(DrawChange::Page {
                index: i,
                children: &d.pages[i].children,
            });
        }
    }
    Ok(())
}

#[cfg(test)]
mod r5_mask_interval_tests {
    use super::*;

    #[test]
    fn r5_4581_two_sibling_masks_starting_at_index_zero_require_intervals_and_render_both() {
        let json = serde_json::json!({
            "schemaVersion": 16,
            "id": "r5-two-masks",
            "name": "Two Sibling Masks",
            "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["frame"]}],
            "nodes": {
                "frame": {
                    "id": "frame",
                    "kind": "frame",
                    "name": "Frame",
                    "width": 260.0,
                    "height": 100.0,
                    "fills": [{"kind": "solid", "color": "#ffffff"}],
                    "children": ["m1", "r1", "m2", "r2"]
                },
                "m1": {
                    "id": "m1",
                    "kind": "rectangle",
                    "name": "Mask 1",
                    "transform": [1.0, 0.0, 0.0, 1.0, 10.0, 10.0],
                    "width": 80.0,
                    "height": 80.0,
                    "mask": true,
                    "fills": [{"kind": "solid", "color": "#000000"}]
                },
                "r1": {
                    "id": "r1",
                    "kind": "rectangle",
                    "name": "Red",
                    "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                    "width": 120.0,
                    "height": 100.0,
                    "fills": [{"kind": "solid", "color": "#ff0000"}]
                },
                "m2": {
                    "id": "m2",
                    "kind": "rectangle",
                    "name": "Mask 2",
                    "transform": [1.0, 0.0, 0.0, 1.0, 160.0, 10.0],
                    "width": 80.0,
                    "height": 80.0,
                    "mask": true,
                    "fills": [{"kind": "solid", "color": "#000000"}]
                },
                "r2": {
                    "id": "r2",
                    "kind": "rectangle",
                    "name": "Blue",
                    "transform": [1.0, 0.0, 0.0, 1.0, 140.0, 0.0],
                    "width": 120.0,
                    "height": 100.0,
                    "fills": [{"kind": "solid", "color": "#0000ff"}]
                }
            }
        });
        let doc: Document = serde_json::from_value(json.clone()).unwrap();
        assert!(needs_intervals(&doc, &doc.nodes["frame"].children, false));
        let mut engine = crate::renderer::Engine::new();
        engine.load_document(&json.to_string()).unwrap();
        let options: crate::renderer::RenderOptions = serde_json::from_value(serde_json::json!({
            "pageId": "p",
            "width": 260,
            "height": 100,
            "view": { "x": 0.0, "y": 0.0, "zoom": 1.0 }
        }))
        .unwrap();
        let buf = engine.render(&options).unwrap();
        let px = |x: usize, y: usize| -> [u8; 4] {
            let i = (y * 260 + x) * 4;
            [buf[i], buf[i + 1], buf[i + 2], buf[i + 3]]
        };
        assert_eq!(
            px(40, 40),
            [255, 0, 0, 255],
            "first masked rect must render red"
        );
        assert_eq!(
            px(200, 40),
            [0, 0, 255, 255],
            "second sibling masked rect must render blue"
        );
    }

    #[test]
    fn rotated_reflected_group_mask_clips_disjoint_upper_groups_across_full_patch_and_tile_compile()
    {
        for mask_type in ["shape", "alpha"] {
            let before = serde_json::json!({
                "schemaVersion": 4,
                "id": "group-mask-7187",
                "name": "Group Mask",
                "pages": [{ "id": "p", "name": "P", "background": "#000000", "children": ["board"] }],
                "nodes": {
                    "board": {
                        "id": "board", "kind": "frame", "name": "Board", "clip": true,
                        "width": 320.0, "height": 200.0,
                        "fills": [{ "kind": "solid", "color": "#102030" }],
                        "children": ["g47", "g48", "g49"]
                    },
                    "g47": {
                        "id": "g47", "kind": "group", "name": "Group 47",
                        "transform": [0.0, 1.0, 1.0, 0.0, 120.0, 130.0],
                        "width": 30.0, "height": 40.0,
                        "children": ["dot"]
                    },
                    "dot": {
                        "id": "dot", "kind": "rectangle", "name": "Dot",
                        "width": 30.0, "height": 40.0,
                        "fills": [{ "kind": "solid", "color": "#ffffff" }]
                    },
                    "g48": {
                        "id": "g48", "kind": "group", "name": "Group 48",
                        "transform": [1.0, 0.0, 0.0, 1.0, 230.0, 10.0],
                        "width": 70.0, "height": 40.0,
                        "children": ["r48"]
                    },
                    "r48": {
                        "id": "r48", "kind": "rectangle", "name": "R48",
                        "width": 70.0, "height": 40.0,
                        "fills": [{ "kind": "solid", "color": "#ff0000" }]
                    },
                    "g49": {
                        "id": "g49", "kind": "group", "name": "Group 49",
                        "transform": [1.0, 0.0, 0.0, 1.0, 10.0, 20.0],
                        "width": 80.0, "height": 50.0,
                        "children": ["r49"]
                    },
                    "r49": {
                        "id": "r49", "kind": "rectangle", "name": "R49",
                        "width": 80.0, "height": 50.0,
                        "fills": [{ "kind": "solid", "color": "#00ff00" }]
                    }
                }
            });
            let mut after = before.clone();
            {
                let nodes = after["nodes"].as_object_mut().unwrap();
                nodes["board"]["children"] = serde_json::json!(["mg"]);
                nodes.insert(
                    "mg".into(),
                    serde_json::json!({
                        "id": "mg", "kind": "group", "name": "Mask group", "blend": "pass-through",
                        "transform": [1.0, 0.0, 0.0, 1.0, 10.0, 10.0],
                        "width": 290.0, "height": 150.0,
                        "children": ["g47", "g48", "g49"]
                    }),
                );
                nodes["g47"]["transform"] = serde_json::json!([0.0, 1.0, 1.0, 0.0, 110.0, 120.0]);
                nodes["g47"]["mask"] = serde_json::json!(true);
                nodes["g47"]["maskType"] = serde_json::json!(mask_type);
                nodes["g48"]["transform"] = serde_json::json!([1.0, 0.0, 0.0, 1.0, 220.0, 0.0]);
                nodes["g49"]["transform"] = serde_json::json!([1.0, 0.0, 0.0, 1.0, 0.0, 10.0]);
            }
            let opts: crate::renderer::RenderOptions = serde_json::from_value(serde_json::json!({
                "pageId": "p", "width": 320, "height": 200,
                "view": { "x": 0.0, "y": 0.0, "zoom": 1.0 },
                "rasterProfile": "analytic"
            }))
            .unwrap();
            let mut engine = crate::renderer::Engine::new();
            engine.load_document(&before.to_string()).unwrap();
            let before_px = engine.render(&opts).unwrap();
            let px = |buf: &[u8], x: usize, y: usize| -> [u8; 4] {
                let i = (y * 320 + x) * 4;
                [buf[i], buf[i + 1], buf[i + 2], buf[i + 3]]
            };
            assert_eq!(px(&before_px, 250, 25), [255, 0, 0, 255], "{mask_type}: g48 visible before");
            assert_eq!(px(&before_px, 40, 40), [0, 255, 0, 255], "{mask_type}: g49 visible before");

            let patch: crate::editing::DocumentPatch = serde_json::from_value(serde_json::json!({
                "fields": {},
                "nodes": {
                    "board": after["nodes"]["board"],
                    "mg": after["nodes"]["mg"],
                    "g47": after["nodes"]["g47"],
                    "g48": after["nodes"]["g48"],
                    "g49": after["nodes"]["g49"]
                }
            }))
            .unwrap();
            let dmg = engine.apply_document_patch_with_damage(&patch).unwrap();
            assert!(dmg.full, "{mask_type}: new mask chain must invalidate full frame");
            let after_px = engine.render(&opts).unwrap();
            assert_eq!(
                px(&after_px, 250, 25),
                [0x10, 0x20, 0x30, 255],
                "{mask_type}: disjoint upper Group 48 must be fully clipped"
            );
            assert_eq!(
                px(&after_px, 40, 40),
                [0x10, 0x20, 0x30, 255],
                "{mask_type}: disjoint upper Group 49 must be fully clipped"
            );
            // Off-mask tile compile over Group 48 must keep mask_id so GPU
            // compositing clips Group 48 even when the mask node is outside tile.
            let crop = engine
                .compile_gpu_region(&opts, crate::math::Rect::new(220, 0, 100, 80), None)
                .unwrap();
            assert!(
                crop.nodes.values().any(|n| n.mask_id.is_some()),
                "{mask_type}: cropped off-mask tile must retain mask_id on mask chain container"
            );
        }
    }

    #[test]
    fn rotated_group_mask_clips_outside_and_preserves_inside_across_profiles_and_mask_types() {
        // Issue #7187: rotated/flipped 86x91 Group 47 mask at the bottom of a Mask group
        // must clip sibling Groups above it everywhere outside Group 47's actual child geometry,
        // while keeping pixels inside Group 47's rotated child geometry visible, across
        // shape / outline / alpha mask types and both Analytic and Figma 4-sample CPU profiles.
        for mask_type in ["shape", "outline", "alpha"] {
            for profile in ["analytic", "figma"] {
                let doc = serde_json::json!({
                    "schemaVersion": 4,
                    "id": "group-mask-7187-full",
                    "name": "Group Mask 7187",
                    "pages": [{ "id": "p", "name": "P", "background": "#000000", "children": ["board"] }],
                    "nodes": {
                        "board": {
                            "id": "board", "kind": "frame", "name": "Board", "clip": true,
                            "width": 320.0, "height": 220.0,
                            "fills": [{ "kind": "solid", "color": "#102030" }],
                            "children": ["mg"]
                        },
                        "mg": {
                            "id": "mg", "kind": "group", "name": "Mask group", "blend": "pass-through",
                            "transform": [1.0, 0.0, 0.0, 1.0, 10.0, 10.0],
                            "width": 300.0, "height": 200.0,
                            "children": ["g47", "g48", "g49"]
                        },
                        "g47": {
                            "id": "g47", "kind": "group", "name": "Group 47", "blend": "pass-through",
                            // Rotated 270deg + flipped horizontally (det = -1), 86x91 local box
                            // placed at (100, 90) inside mg -> world x in [110, 201], y in [100, 186].
                            "transform": [0.0, 1.0, 1.0, 0.0, 100.0, 90.0],
                            "width": 86.0, "height": 91.0,
                            "mask": true,
                            "maskType": mask_type,
                            "children": ["dot_a", "dot_b"]
                        },
                        "dot_a": {
                            "id": "dot_a", "kind": "rectangle", "name": "Dot A",
                            "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                            "width": 24.0, "height": 24.0,
                            "fills": [{ "kind": "solid", "color": "#ffffff" }]
                        },
                        "dot_b": {
                            "id": "dot_b", "kind": "rectangle", "name": "Dot B",
                            "transform": [1.0, 0.0, 0.0, 1.0, 62.0, 67.0],
                            "width": 24.0, "height": 24.0,
                            "fills": [{ "kind": "solid", "color": "#ffffff" }]
                        },
                        "g48": {
                            "id": "g48", "kind": "group", "name": "Group 48",
                            "transform": [1.0, 0.0, 0.0, 1.0, 210.0, 10.0],
                            "width": 70.0, "height": 40.0,
                            "children": ["r48"]
                        },
                        "r48": {
                            "id": "r48", "kind": "rectangle", "name": "R48",
                            "width": 70.0, "height": 40.0,
                            "fills": [{ "kind": "solid", "color": "#ff0000" }]
                        },
                        "g49": {
                            "id": "g49", "kind": "group", "name": "Group 49",
                            "transform": [1.0, 0.0, 0.0, 1.0, 0.0, 0.0],
                            "width": 300.0, "height": 200.0,
                            "children": ["r49"]
                        },
                        "r49": {
                            "id": "r49", "kind": "rectangle", "name": "R49",
                            "width": 300.0, "height": 200.0,
                            "fills": [{ "kind": "solid", "color": "#00ff00" }]
                        }
                    }
                });
                let opts: crate::renderer::RenderOptions = serde_json::from_value(serde_json::json!({
                    "pageId": "p", "width": 320, "height": 220,
                    "view": { "x": 0.0, "y": 0.0, "zoom": 1.0 },
                    "rasterProfile": profile
                }))
                .unwrap();
                let mut engine = crate::renderer::Engine::new();
                engine.load_document(&doc.to_string()).unwrap();
                let buf = engine.render(&opts).unwrap();
                let px = |x: usize, y: usize| -> [u8; 4] {
                    let i = (y * 320 + x) * 4;
                    [buf[i], buf[i + 1], buf[i + 2], buf[i + 3]]
                };
                // Outside g47 (over g48 and g49): must show board background (#102030), 0 leaked red/green.
                assert_eq!(
                    px(240, 30),
                    [0x10, 0x20, 0x30, 255],
                    "{mask_type}/{profile}: upper Group 48 outside mask must be clipped"
                );
                assert_eq!(
                    px(40, 40),
                    [0x10, 0x20, 0x30, 255],
                    "{mask_type}/{profile}: upper Group 49 outside mask must be clipped"
                );
                // Inside g47's bounding box (110..201, 100..186) but in the empty gap between dot_a and dot_b:
                // dot_a maps to world [110..134, 100..124], dot_b maps to world [177..201, 162..186].
                // Center gap (155, 145) must ALSO be clipped to board background!
                assert_eq!(
                    px(155, 145),
                    [0x10, 0x20, 0x30, 255],
                    "{mask_type}/{profile}: gap inside rotated Group mask bbox must be clipped"
                );
                // Inside rotated dot_a (122, 112) and dot_b (189, 174): Group 49's green must remain visible!
                assert_eq!(
                    px(122, 112),
                    [0x00, 0xff, 0x00, 255],
                    "{mask_type}/{profile}: pixels inside rotated dot_a must stay visible"
                );
                assert_eq!(
                    px(189, 174),
                    [0x00, 0xff, 0x00, 255],
                    "{mask_type}/{profile}: pixels inside rotated dot_b must stay visible"
                );
            }
        }
    }
}
