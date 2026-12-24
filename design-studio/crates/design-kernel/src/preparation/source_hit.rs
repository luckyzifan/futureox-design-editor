//! Read-only picking against the resolved source that already supplied the pixels.
//! No file acquisition, document clone, render, or persistent picking cache.
use crate::{
    math::{Point, Transform},
    scene::{Document, Node},
};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Query {
    pub document_id: String,
    pub stage_id: String,
    pub root_id: String,
    pub point: Point,
    pub zoom: f64,
    pub deep: bool,
}
type Hit<'a> = (&'a Node, Transform);

fn sibling_active_masks<'a>(doc: &'a Document, children: &[String]) -> Vec<Option<&'a Node>> {
    let mut masks = Vec::with_capacity(children.len());
    let mut active = None;
    for id in children {
        masks.push(active);
        if let Some(sibling) = doc.nodes.get(id) {
            if sibling.mask_chain == Some(crate::scene::MaskChain::Break) {
                active = None;
            } else if sibling.mask && sibling.visible {
                active = Some(sibling);
            }
        }
    }
    masks
}

pub(super) fn pick(doc: &Document, authored: &Document, q: &Query) -> Result<Value, String> {
    if !q.point.finite()
        || !(0.001..=512.).contains(&q.zoom)
        || [&q.document_id, &q.stage_id, &q.root_id]
            .iter()
            .any(|id| id.is_empty() || id.len() > 1024)
    {
        return Err("Invalid source hit query".into());
    }
    if doc.id != q.document_id
        || !doc
            .pages
            .first()
            .is_some_and(|p| p.children.len() == 1 && p.children[0] == q.stage_id)
    {
        return Ok(Value::Null);
    }
    let Some(stage) = doc.nodes.get(&q.stage_id) else {
        return Ok(Value::Null);
    };
    if !stage.children.contains(&q.root_id) {
        return Ok(Value::Null);
    }
    let Some(root) = doc.nodes.get(&q.root_id) else {
        return Ok(Value::Null);
    };
    let camera = Transform([
        q.zoom,
        0.,
        0.,
        q.zoom,
        -q.point.x * q.zoom,
        -q.point.y * q.zoom,
    ]);
    let origin = Point::new(0., 0.);
    fn visit<'a>(
        doc: &'a Document,
        authored: &Document,
        n: &'a Node,
        parent: Transform,
        camera: Transform,
        point: Point,
        deep: bool,
        left: &mut usize,
    ) -> Result<Option<Hit<'a>>, String> {
        *left = left.checked_sub(1).ok_or("Source hit work limit")?;
        if !n.visible || n.locked {
            return Ok(None);
        }
        let world = parent.concat(n.transform);
        let device = camera.concat(world);
        if n.clip && !crate::hit_test_fill_device(n, point, device)? {
            return Ok(None);
        }
        // Rich text is painted as a group of resolved spans. The authored text
        // box remains selectable, including whitespace between glyphs.
        if authored.nodes.get(&n.id).is_some_and(|a| a.kind == "text") {
            let Ok(inv) = device.inverse() else {
                return Ok(None);
            };
            let p = inv.point(point);
            return Ok(
                (p.x >= 0. && p.y >= 0. && p.x <= n.width && p.y <= n.height).then_some((n, world)),
            );
        }
        let barrier = !deep
            && (n.kind == "group"
                || n.component.is_some()
                || n.component_set
                || n.instance.is_some()
                || n.boolean_operation.is_some());
        // Text expansion may generate paint children; the editable text owns their hit.
        if n.kind != "text" {
            let children = n.render_children();
            let active_masks = if n.boolean_operation.is_none() {
                sibling_active_masks(doc, children)
            } else {
                Vec::new()
            };
            for (index, id) in children.iter().enumerate().rev() {
                if let Some(child) = doc.nodes.get(id) {
                    if child.mask {
                        continue;
                    }
                    if n.boolean_operation.is_none()
                        && child.mask_chain != Some(crate::scene::MaskChain::Break)
                    {
                        if let Some(mask) = active_masks[index] {
                            let outline = mask.mask_type.as_deref() == Some("outline");
                            if (!outline && mask.opacity <= 0.)
                                || !crate::hit_test_fill_device(
                                    mask,
                                    point,
                                    device.concat(mask.transform),
                                )?
                            {
                                continue;
                            }
                        }
                    }
                    if let Some(hit) =
                        visit(doc, authored, child, world, camera, point, deep, left)?
                    {
                        return Ok(Some(if barrier { (n, world) } else { hit }));
                    }
                }
            }
        }
        if n.kind == "group" {
            return Ok(None);
        }
        // Reject distant ordinary shapes without expanding their paths. Imported
        // networks, vector data, and strokes may extend outside the authored box.
        if n.network.is_none()
            && n.vector_geometry.is_none()
            && n.strokes.is_empty()
            && n.boolean_operation.is_none()
        {
            let Ok(inv) = device.inverse() else {
                return Ok(None);
            };
            let p = inv.point(point);
            if p.x < 0. || p.y < 0. || p.x > n.width || p.y > n.height {
                return Ok(None);
            }
        }
        let painted = crate::hit_test_device(n, point, device, 5.)?;
        // Transparent clipped frames still own their geometric containment;
        // hit_test_device intentionally ignores unpainted frames.
        let contained =
            n.kind == "frame" && n.clip && crate::hit_test_fill_device(n, point, device)?;
        Ok((painted || contained).then_some((n, world)))
    }
    let hit = visit(
        doc,
        authored,
        root,
        stage.transform,
        camera,
        origin,
        q.deep,
        &mut 32768,
    )?;
    Ok(match hit {
        None => json!({"hit":null}),
        Some((n, m)) => {
            let corners = [(0., 0.), (n.width, 0.), (n.width, n.height), (0., n.height)]
                .map(|(x, y)| m.point(Point::new(x, y)));
            if !corners.iter().all(|p| p.finite()) {
                return Ok(Value::Null);
            }
            json!({"hit":{"nodeId":n.id,"corners":corners}})
        }
    })
}

#[cfg(test)]
mod tests;
