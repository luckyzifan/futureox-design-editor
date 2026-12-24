use super::{Error, export_checkpoint, scope_dependencies};
use crate::{prototype::Action, scene::Document};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

pub(super) fn scope_page(
    mut doc: Document,
    page_id: &str,
    compatibility: bool,
) -> Result<(Document, BTreeSet<String>), Error> {
    export_checkpoint()?;
    doc.validate().map_err(Error::Unsupported)?;
    let page = doc
        .pages
        .iter()
        .find(|page| page.id == page_id)
        .ok_or_else(|| Error::Unsupported("FIG export page missing".into()))?;
    let nodes = crate::fig_prototype::page_frame_set(&doc, page);
    let dependencies = scope_dependencies(&doc, &nodes)?;
    let mut retained = nodes.clone();
    retained.extend(dependencies.nodes);
    doc.name = page.name.clone();
    doc.pages.retain(|page| page.id == page_id);
    let mut dependency_pages: Vec<String> = Vec::new();
    for (suffix, name, roots) in [
        (
            "pattern-sources",
            "Pattern sources",
            dependencies.pattern_roots,
        ),
        (
            "component-sources",
            "Component sources",
            dependencies.component_roots,
        ),
    ] {
        if roots.is_empty() {
            continue;
        }
        let mut dependency_page_id = format!("{page_id}:{suffix}");
        let mut attempt = 1u32;
        while doc.nodes.contains_key(&dependency_page_id)
            || doc.pages.iter().any(|page| page.id == dependency_page_id)
        {
            attempt = attempt.saturating_add(1);
            dependency_page_id = format!("{page_id}:{suffix}-{attempt}");
        }
        doc.pages.push(crate::scene::Page {
            guides: Vec::new(),
            variable_modes: BTreeMap::new(),
            id: dependency_page_id.clone(),
            name: name.into(),
            children: roots,
            background: "#ffffff".into(),
        });
        dependency_pages.push(dependency_page_id);
    }
    if !dependency_pages.is_empty() {
        let mut internal_pages: Vec<String> = doc
            .design_system
            .as_ref()
            .and_then(|system| system.sketch_containers.get("figDocument"))
            .and_then(|receipt| receipt.get("internalPages"))
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .filter(|id| *id == page_id)
            .map(str::to_owned)
            .collect();
        internal_pages.extend(dependency_pages);
        let system = doc.design_system.get_or_insert_with(Default::default);
        let receipt = system
            .sketch_containers
            .entry("figDocument".into())
            .or_insert_with(|| json!({"source": "figma"}));
        if !receipt.is_object() {
            *receipt = json!({"source": "figma"});
        }
        if let Some(receipt) = receipt.as_object_mut() {
            receipt.insert("source".into(), json!("figma"));
            receipt.insert("internalPages".into(), json!(internal_pages));
        }
    }
    doc.nodes.retain(|id, _| retained.contains(id));
    doc.reviews.retain(|review| review.page_id == page_id);
    doc.animations.retain(|clip| clip.page_id == page_id);
    if let Some(system) = &mut doc.design_system {
        system.font_sources.retain(|id, _| retained.contains(id));
        if doc.nodes.values().all(|node| node.sketch_data.is_none()) {
            system.sketch_datasets.clear();
        }
    }
    if let Some(proto) = &mut doc.prototype {
        proto.interactions.retain(|id, _| nodes.contains(id));
        if proto
            .start_node
            .as_ref()
            .is_some_and(|id| !nodes.contains(id))
        {
            proto.start_node = None;
        }
        if let Some(flows) = &mut proto.flows {
            flows.retain(|flow| nodes.contains(&flow.start_node));
        }
    }
    let mut discarded = BTreeSet::new();
    if compatibility {
        prune_scoped_prototype(&mut doc, &mut discarded);
    }
    export_checkpoint()?;
    doc.validate().map_err(|e| {
        Error::Unsupported(format!(
            "FIG page references content outside its scope: {e}"
        ))
    })?;
    Ok((doc, discarded))
}

// Only explicit compatibility export can omit actions invalidated by
// restricting the document to a page; the strict API still refuses them.
fn prune_scoped_prototype(doc: &mut Document, discarded: &mut BTreeSet<String>) {
    let Some(proto) = doc.prototype.as_mut() else {
        return;
    };
    let nodes = &doc.nodes;
    let clips: BTreeSet<&str> = doc.animations.iter().map(|clip| clip.id.as_str()).collect();
    let available = |a: &Action| match a.kind.as_str() {
        "navigate" | "overlay" | "swap-overlay" | "scroll-to" | "swap-with" | "change-to"
        | "set-visibility" | "media" => {
            !a.target.as_ref().is_some_and(|id| !nodes.contains_key(id))
        }
        "play-animation" | "pause-animation" | "stop-animation" => {
            !a.clip_id.as_deref().is_some_and(|id| !clips.contains(id))
        }
        _ => true,
    };
    fn prune(
        actions: &mut Vec<Action>,
        available: &impl Fn(&Action) -> bool,
        discarded: &mut BTreeSet<String>,
    ) {
        actions.retain_mut(|action| {
            if !available(action) {
                discarded.insert("discarded-prototype-action-outside-page".into());
                return false;
            }
            let had_branches = action.then_actions.as_ref().is_some_and(|b| !b.is_empty())
                || action.else_actions.as_ref().is_some_and(|b| !b.is_empty());
            if let Some(branch) = action.then_actions.as_mut() {
                prune(branch, available, discarded);
            }
            if let Some(branch) = action.else_actions.as_mut() {
                prune(branch, available, discarded);
            }
            // Both branches must remain defined for an if action. A completely
            // empty conditional can be omitted; a one-sided branch must not be
            // promoted to unconditional behavior.
            if action.kind == "if"
                && had_branches
                && action.then_actions.as_ref().is_some_and(Vec::is_empty)
                && action.else_actions.as_ref().is_some_and(Vec::is_empty)
            {
                discarded.insert("discarded-prototype-action-outside-page".into());
                return false;
            }
            true
        });
    }
    proto.interactions.retain(|_, interactions| {
        for interaction in interactions.iter_mut() {
            prune(&mut interaction.actions, &available, discarded);
            if let Some(end) = interaction.end_actions.as_mut() {
                prune(end, &available, discarded);
                if end.is_empty() {
                    interaction.end_actions = None;
                }
            }
        }
        interactions.retain(|interaction| {
            !interaction.actions.is_empty()
                || interaction
                    .end_actions
                    .as_ref()
                    .is_some_and(|end| !end.is_empty())
        });
        !interactions.is_empty()
    });
}
