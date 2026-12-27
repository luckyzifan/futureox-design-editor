//! Bounded local attribution for FIG export fidelity and compatibility notes.
//!
//! The anonymous note slugs stay content-free for logs, telemetry and
//! automation. This module only carries the local review list shown in the
//! interactive export dialog: the affected page/layer identity plus the
//! concrete document property path and stable note code. Every entry is
//! bounded, sanitized, deduplicated and capped so a hostile or enormous
//! document cannot grow the report without limit.
use super::{Document, Error, FigExporter};
use serde::Serialize;
use std::collections::{BTreeSet, HashMap, HashSet};

pub(super) const AFFECTED_ENTRY_CAP: usize = 256;
const ID_CAP: usize = 256;
const NAME_CAP: usize = 1024;
const PROPERTY_CAP: usize = 256;
const NOTE_CAP: usize = 160;

fn bounded(raw: &str, cap: usize) -> String {
    let mut out = String::new();
    let mut used = 0usize;
    for ch in raw.chars() {
        let width = ch.len_utf16();
        if used + width > cap {
            break;
        }
        used += width;
        out.push(if ch.is_control() { ' ' } else { ch });
    }
    out
}

/// One local affected-object entry for the interactive export review.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FigExportAffectedLayer {
    pub page_id: String,
    pub page_name: String,
    pub node_id: String,
    pub node_name: String,
    pub property: String,
    pub note_code: String,
}

/// Internal deduplicated entry carrying resolved local context.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct AffectedNote {
    pub note_code: String,
    pub property: String,
    pub page_id: String,
    pub page_name: String,
    pub node_id: String,
    pub node_name: String,
}

impl AffectedNote {
    pub(super) fn new(
        note: &str,
        property: &str,
        page_id: &str,
        page_name: &str,
        node_id: &str,
        node_name: &str,
    ) -> Self {
        let note_code = bounded(note, NOTE_CAP);
        let property = bounded(property, PROPERTY_CAP);
        Self {
            note_code: if note_code.is_empty() {
                "unknown-note".into()
            } else {
                note_code
            },
            property: if property.is_empty() {
                "document".into()
            } else {
                property
            },
            page_id: bounded(page_id, ID_CAP),
            page_name: bounded(page_name, NAME_CAP),
            node_id: bounded(node_id, ID_CAP),
            node_name: bounded(node_name, NAME_CAP),
        }
    }

    pub(super) fn node(note: &str, property: &str, node_id: &str, node_name: &str, pages: &PageIndex) -> Self {
        let (page_id, page_name) = pages.node_page(node_id);
        Self::new(note, property, page_id, page_name, node_id, node_name)
    }

    pub(super) fn document(note: &str, property: &str) -> Self {
        Self::new(note, property, "", "", "", "")
    }

    pub(super) fn page(note: &str, property: &str, page_id: &str, page_name: &str) -> Self {
        Self::new(note, property, page_id, page_name, "", "")
    }

    pub(super) fn into_public(self) -> FigExportAffectedLayer {
        FigExportAffectedLayer {
            page_id: self.page_id,
            page_name: self.page_name,
            node_id: self.node_id,
            node_name: self.node_name,
            property: self.property,
            note_code: self.note_code,
        }
    }
}

pub(super) fn insert_affected(
    entries: &mut BTreeSet<AffectedNote>,
    entry: AffectedNote,
) {
    if entries.len() < AFFECTED_ENTRY_CAP || entries.contains(&entry) {
        entries.insert(entry);
    }
}

/// Resolve node ownership from the current (scoped) page tree once.
#[derive(Default)]
pub(super) struct PageIndex {
    nodes: HashMap<String, (String, String, String)>,
}

/// Bounded collector used by the compatibility copy before encoding starts.
pub(super) struct DiscardCollector {
    codes: BTreeSet<String>,
    affected: BTreeSet<AffectedNote>,
    pages: PageIndex,
    current: Option<(String, String, String, String)>,
}

impl DiscardCollector {
    pub(super) fn new(doc: &Document) -> Self {
        Self {
            codes: BTreeSet::new(),
            affected: BTreeSet::new(),
            pages: PageIndex::new(doc),
            current: None,
        }
    }

    pub(super) fn enter_id(&mut self, node_id: &str) {
        let (page_id, page_name) = self.pages.node_page(node_id);
        self.current = Some((
            page_id.to_owned(),
            page_name.to_owned(),
            node_id.to_owned(),
            self.pages.node_name(node_id).to_owned(),
        ));
    }

    pub(super) fn leave(&mut self) {
        self.current = None;
    }

    pub(super) fn note(&mut self, note: &str, property: &str) {
        self.codes.insert(note.to_owned());
        let entry = match &self.current {
            Some((page_id, page_name, node_id, node_name)) => {
                AffectedNote::new(note, property, page_id, page_name, node_id, node_name)
            }
            None => AffectedNote::document(note, property),
        };
        insert_affected(&mut self.affected, entry);
    }

    pub(super) fn resource(&mut self, note: &str, property: &str) {
        self.codes.insert(note.to_owned());
        insert_affected(&mut self.affected, AffectedNote::document(note, property));
    }

    pub(super) fn finish(self, discarded: &mut BTreeSet<String>) -> BTreeSet<AffectedNote> {
        discarded.extend(self.codes);
        self.affected
    }
}

impl PageIndex {
    pub(super) fn new(doc: &Document) -> Self {
        let mut index = Self::default();
        for page in &doc.pages {
            let mut stack: Vec<&str> = page.children.iter().map(String::as_str).collect();
            let mut seen = HashSet::new();
            while let Some(id) = stack.pop() {
                if !seen.insert(id) {
                    continue;
                }
                let Some(node) = doc.nodes.get(id) else {
                    continue;
                };
                index.nodes.entry(id.to_owned()).or_insert_with(|| {
                    (page.id.clone(), page.name.clone(), node.name.clone())
                });
                stack.extend(node.children.iter().map(String::as_str));
            }
        }
        index
    }

    pub(super) fn node_page(&self, node_id: &str) -> (&str, &str) {
        self.nodes
            .get(node_id)
            .map_or(("", ""), |(page_id, page_name, _)| (page_id, page_name))
    }

    pub(super) fn node_name(&self, node_id: &str) -> &str {
        self.nodes.get(node_id).map_or("", |(_, _, name)| name)
    }

}

impl FigExporter<'_> {
    /// Record a fidelity note together with its local layer attribution.
    pub(super) fn note_fidelity(&mut self, note: &str, property: &str, node_id: Option<&str>) {
        super::insert_fidelity_note(&mut self.fidelity_notes, note);
        let entry = match node_id {
            Some(node_id) => AffectedNote::node(
                note,
                property,
                node_id,
                self.page_index.node_name(node_id),
                &self.page_index,
            ),
            None => AffectedNote::document(note, property),
        };
        insert_affected(&mut self.fidelity_affected, entry);
    }

}

fn public_affected(affected: BTreeSet<AffectedNote>) -> Vec<FigExportAffectedLayer> {
    affected
        .into_iter()
        .take(AFFECTED_ENTRY_CAP)
        .map(AffectedNote::into_public)
        .collect()
}

pub(crate) fn export_fig_report_owned(
    doc: Document,
    page_id: Option<&str>,
    preview_font: Option<&[u8]>,
) -> Result<(Vec<u8>, BTreeSet<String>, BTreeSet<String>, Vec<FigExportAffectedLayer>), Error> {
    let scoped = if let Some(id) = page_id {
        super::page_scope::scope_page(doc, id, false)?.0
    } else {
        doc
    };
    let (bytes, omitted, notes, affected) =
        super::finish_fig_owned(scoped, preview_font, page_id.is_none())?;
    Ok((bytes, omitted, notes, public_affected(affected)))
}

pub(crate) fn export_fig_relaxed_report_owned(
    doc: Document,
    page_id: Option<&str>,
    preview_font: Option<&[u8]>,
) -> Result<
    (
        Vec<u8>,
        BTreeSet<String>,
        BTreeSet<String>,
        BTreeSet<String>,
        Vec<FigExportAffectedLayer>,
    ),
    Error,
> {
    let (mut scoped, mut discarded) = if let Some(id) = page_id {
        super::page_scope::scope_page(doc, id, true)?
    } else {
        (doc, BTreeSet::new())
    };
    let mut affected = super::compat::discard_fig_compat_features(&mut scoped, &mut discarded);
    if discarded.contains("discarded-prototype-action-outside-page") {
        let page_name = scoped.pages.first().map_or("", |page| page.name.as_str());
        insert_affected(
            &mut affected,
            AffectedNote::page(
                "discarded-prototype-action-outside-page",
                "prototype.interactions",
                page_id.unwrap_or(""),
                page_name,
            ),
        );
    }
    let (bytes, omitted, mut notes, fidelity_affected) =
        super::finish_fig_owned(scoped, preview_font, true)?;
    for entry in fidelity_affected {
        insert_affected(&mut affected, entry);
    }
    if discarded.contains("discarded-display-p3-compositing-space") {
        super::insert_fidelity_note(
            &mut notes,
            "display-p3-compositing-space-not-expressible-in-fig",
        );
        insert_affected(
            &mut affected,
            AffectedNote::document(
                "display-p3-compositing-space-not-expressible-in-fig",
                "colorManagement.compositingSpace",
            ),
        );
    }
    // The compatibility path returns its own discarded set plus the local
    // attribution entries collected before the copy was mutated.
    Ok((bytes, omitted, notes, discarded, public_affected(affected)))
}
