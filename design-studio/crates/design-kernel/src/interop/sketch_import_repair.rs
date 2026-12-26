//! Controlled Sketch import compatibility helpers (#7531, #7532):
//! - Collapses provably degenerate normalized `NaN` coordinates (`0.0 / 0.0`)
//!   on explicitly zero-extent `shapePath` axes while keeping non-zero axes,
//!   non-`NaN` non-finite values, and scene-level finite validation fail-closed.
//! - Inspects duplicate native Sketch `do_objectID` collisions with exact
//!   conflicting object classes, counts, and structured ambiguity reasons.
//! - Provides explicit opt-in isolated-copy repair ONLY for provably
//!   unambiguous ancestor `shapeGroup` + descendant `shapePath` collisions
//!   with zero symbol, override, prototype flow, export, or alias ambiguity.
use super::archive::write_sketch_zip;
use super::sketch_export::sketch_id;
use super::sketch_identities::{native_id, original_id};
use super::sketch_metadata_and_archive::{
    SketchImportRole, import_sketch_parts_with_role, parse_sketch_archive_parts,
    read_sketch_archive_files, sketch_bool,
};
use super::sketch_path_fillet::apply_sketch_shape_path_corners;
use super::sketch_styles::{bool_at, sketch_curve_mode};
use super::sketch_symbols::{
    MAX_IMPORT_WARNINGS, SketchImportReport, finish_sketch_report, import_sketch_report,
};
use super::{Error, Result, f64_at, point_xy};
use crate::scene::{CurveMode, Edge, Network, Node, Vertex};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

const MAX_TRAVERSAL_DEPTH: usize = 512;
const MAX_JSON_WALK_DEPTH: usize = 32;
const MAX_CONFLICT_GROUPS_REPORTED: usize = 256;

const DEGENERATE_AXIS_NAN_NOTE: &str = "zero-extent-path-nan-axis-collapsed";
const DUPLICATE_ID_REPAIR_WARNING: &str = "Sketch: repaired unambiguous duplicate native object IDs on an isolated import copy; keep the original .sketch file.";

/// Explicit options controlling Sketch archive import.
/// All compatibility repair switches default to `false` so standard imports
/// remain strict and fail-closed.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SketchImportOptions {
    /// Explicitly opt into repairing provably unambiguous legacy duplicate
    /// native `do_objectID` chains (ancestor `shapeGroup` + descendant
    /// `shapePath` with zero symbol, override, prototype flow, export, or
    /// alias references) on an isolated copy of the parsed archive. Ambiguous
    /// duplicates still fail closed.
    #[serde(default)]
    pub repair_unambiguous_duplicate_ids: bool,
}

impl SketchImportOptions {
    pub fn from_json(raw: &str) -> Result<Self> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Ok(Self::default());
        }
        serde_json::from_str::<Self>(trimmed)
            .map_err(|_| Error::SketchImportRefusal(SketchImportRefusal::InvalidImportOptions))
    }
}

/// Structured reason explaining why a duplicate native `do_objectID` group
/// cannot be repaired automatically without risking wrong mapping.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SketchDuplicateIdAmbiguity {
    /// Conflicting objects do not form a strict ancestor `shapeGroup` ->
    /// descendant `shapePath` chain (e.g., sibling collision, page collision,
    /// empty ID, or non-shapeGroup/shapePath classes).
    UnsupportedClassOrHierarchy,
    /// Conflicting ID is referenced by symbol instance `overrideValues`,
    /// legacy `overrides`, or symbol master `overrideProperties`.
    ReferencedBySymbolOverride,
    /// Conflicting ID belongs to or collides with a `symbolMaster`,
    /// `symbolInstance`, or `symbolID` (including embedded `foreignSymbols`).
    SymbolLinkage,
    /// Conflicting ID is referenced by a prototype flow
    /// (`destinationArtboardID`, `isFlowHome`, or `prototypeInteractions`).
    ReferencedByPrototypeFlow,
    /// Conflicting ID is referenced by `exportOptions.includedLayerIds` or
    /// slice/export targets.
    ReferencedByExportOrSlice,
    /// Conflicting ID is referenced by `sharedStyleID`, document/shared style
    /// or swatch IDs, or `userInfo["com.futureox.design-kernel"].originalId`.
    ReferencedByExternalOrAlias,
}

impl SketchDuplicateIdAmbiguity {
    pub fn code(self) -> &'static str {
        match self {
            Self::UnsupportedClassOrHierarchy => "unsupported-class-or-hierarchy",
            Self::ReferencedBySymbolOverride => "referenced-by-symbol-override",
            Self::SymbolLinkage => "symbol-linkage",
            Self::ReferencedByPrototypeFlow => "referenced-by-prototype-flow",
            Self::ReferencedByExportOrSlice => "referenced-by-export-or-slice",
            Self::ReferencedByExternalOrAlias => "referenced-by-external-or-alias",
        }
    }
}

/// Per-ID conflict summary (content-free: classes, counts, repairability, and
/// structured ambiguity reasons only — no layer names or raw IDs).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SketchDuplicateIdConflictGroup {
    pub object_classes: Vec<String>,
    pub occurrence_count: usize,
    pub repairable: bool,
    pub ambiguity_reasons: Vec<SketchDuplicateIdAmbiguity>,
}

/// Read-only compatibility inspection result for a `.sketch` archive.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SketchImportCompatibilityInspection {
    pub has_duplicate_id_conflicts: bool,
    pub conflicting_id_count: usize,
    pub total_conflicting_objects: usize,
    pub object_class_counts: BTreeMap<String, usize>,
    pub repairable_group_count: usize,
    pub ambiguous_group_count: usize,
    pub can_repair_unambiguous: bool,
    pub conflict_groups: Vec<SketchDuplicateIdConflictGroup>,
    pub degenerate_zero_extent_nan_path_count: usize,
}

/// Audit summary attached when explicit isolated-copy duplicate-ID repair runs.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SketchDuplicateIdRepairSummary {
    pub repaired_group_count: usize,
    pub reassigned_object_count: usize,
    pub object_class_counts: BTreeMap<String, usize>,
    pub conflict_groups: Vec<SketchDuplicateIdConflictGroup>,
}

/// Structured fail-closed refusal for explicit Sketch import compatibility
/// operations.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "code", rename_all = "kebab-case")]
pub enum SketchImportRefusal {
    InvalidImportOptions,
    AmbiguousDuplicateObjectIds {
        inspection: Box<SketchImportCompatibilityInspection>,
    },
}

impl SketchImportRefusal {
    pub fn code(&self) -> &'static str {
        match self {
            Self::InvalidImportOptions => "invalid-sketch-import-options",
            Self::AmbiguousDuplicateObjectIds { .. } => "ambiguous-duplicate-sketch-object-ids",
        }
    }
}

impl std::fmt::Display for SketchImportRefusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InvalidImportOptions => write!(f, "invalid Sketch import options"),
            Self::AmbiguousDuplicateObjectIds { inspection } => {
                let classes = inspection
                    .object_class_counts
                    .iter()
                    .map(|(class, count)| format!("{class}×{count}"))
                    .collect::<Vec<_>>()
                    .join(", ");
                let reasons = inspection
                    .conflict_groups
                    .iter()
                    .flat_map(|group| group.ambiguity_reasons.iter().copied())
                    .collect::<BTreeSet<_>>()
                    .into_iter()
                    .map(SketchDuplicateIdAmbiguity::code)
                    .collect::<Vec<_>>()
                    .join(", ");
                write!(
                    f,
                    "ambiguous duplicate native Sketch object IDs cannot be repaired automatically ({} conflicting ID(s), {} ambiguous group(s); classes: {}; reasons: {})",
                    inspection.conflicting_id_count,
                    inspection.ambiguous_group_count,
                    classes,
                    reasons
                )
            }
        }
    }
}

// ---------------------------------------------------------------------------
// #7531 — Degenerate zero-extent normalized shapePath curvePoints decoding
// ---------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, Default)]
pub(super) struct DegenerateAxisCollapse {
    zero_width: bool,
    zero_height: bool,
}

impl DegenerateAxisCollapse {
    pub(super) fn from_frame(frame: &Value, normalized: bool) -> Self {
        if !normalized {
            return Self::default();
        }
        let width = frame.get("width").and_then(Value::as_f64);
        let height = frame.get("height").and_then(Value::as_f64);
        let valid_extents = matches!(
            (width, height),
            (Some(w), Some(h)) if w.is_finite() && h.is_finite() && w >= 0.0 && h >= 0.0
        );
        Self {
            zero_width: valid_extents && width == Some(0.0),
            zero_height: valid_extents && height == Some(0.0),
        }
    }

    fn decode_xy(self, value: &Value, collapsed: &mut bool) -> (f64, f64) {
        let (mut x, mut y) = point_xy(value);
        // Only IEEE-754 NaN (0.0 / 0.0) on an explicitly zero-extent normalized
        // axis is provably 0.0. Infinity/negative-infinity and any non-finite
        // value on a non-zero axis stay uncollapsed so scene validation rejects.
        if self.zero_width && x.is_nan() {
            x = 0.0;
            *collapsed = true;
        }
        if self.zero_height && y.is_nan() {
            y = 0.0;
            *collapsed = true;
        }
        (x, y)
    }

    fn decode_point(self, value: &Value, collapsed: &mut bool) -> crate::math::Point {
        let (x, y) = self.decode_xy(value, collapsed);
        crate::math::Point::new(x, y)
    }
}

pub(super) struct ShapePathDecodeInput<'a> {
    pub(super) layer: &'a Value,
    pub(super) frame: &'a Value,
    pub(super) style: &'a Value,
    pub(super) points: &'a [Value],
    pub(super) normalized: bool,
    pub(super) is_open: bool,
}

pub(super) fn decode_sketch_shape_path(
    input: ShapePathDecodeInput<'_>,
    node: &mut Node,
    import_lossy: &mut Vec<String>,
) {
    let collapse = DegenerateAxisCollapse::from_frame(input.frame, input.normalized);
    let mut collapsed_degenerate_nan = false;
    let mut network = Network {
        filled_faces: None,
        curve_modes: None,
        vertices: Vec::with_capacity(input.points.len()),
        edges: Vec::with_capacity(input.points.len()),
        fill_rule: if input
            .style
            .get("windingRule")
            .or_else(|| input.layer.get("windingRule"))
            .and_then(Value::as_u64)
            .unwrap_or(1)
            == 0
        {
            "nonzero"
        } else {
            "evenodd"
        }
        .into(),
    };
    // Explicit handle flags own the rendered geometry, just as in
    // sketch::CurveContour. curveMode is an editing constraint: real Sketch
    // paths can retain an active one-sided curve on a Straight point.
    let mut outgoing: Vec<Option<crate::math::Point>> = Vec::with_capacity(input.points.len());
    let mut incoming: Vec<Option<crate::math::Point>> = Vec::with_capacity(input.points.len());
    let mut corner_radii: Vec<f64> = Vec::with_capacity(input.points.len());
    let mut any_corner_radius = false;
    let mut curve_modes: BTreeMap<String, CurveMode> = BTreeMap::new();

    for (i, pt) in input.points.iter().enumerate() {
        let anchor = pt.get("point").unwrap_or(&Value::Null);
        let (vx, vy) = collapse.decode_xy(anchor, &mut collapsed_degenerate_nan);
        network.vertices.push(Vertex {
            id: format!("v{i}"),
            x: vx,
            y: vy,
        });
        if let Some(mode) = sketch_curve_mode(pt.get("curveMode")) {
            curve_modes.insert(format!("v{i}"), mode);
        }
        let has_from = bool_at(pt, "hasCurveFrom");
        let has_to = bool_at(pt, "hasCurveTo");
        let to = if has_to {
            pt.get("curveTo")
                .map(|value| collapse.decode_point(value, &mut collapsed_degenerate_nan))
        } else {
            None
        };
        let from = if has_from {
            pt.get("curveFrom")
                .map(|value| collapse.decode_point(value, &mut collapsed_degenerate_nan))
        } else {
            None
        };
        incoming.push(to);
        outgoing.push(from);
        let radius = f64_at(pt, "cornerRadius");
        any_corner_radius |= radius != 0.;
        corner_radii.push(radius);
    }
    let n = network.vertices.len();
    for i in 0..n {
        let next = (i + 1) % n;
        let (from, to) = (
            network.vertices[i].id.clone(),
            network.vertices[next].id.clone(),
        );
        // edge i->next takes c1 from point[i].curveFrom and c2 from point[next].curveTo.
        network.edges.push(Edge {
            id: format!("e{i}"),
            from,
            to,
            c1: outgoing[i],
            c2: incoming[next],
        });
    }
    if !curve_modes.is_empty() {
        network.curve_modes = Some(Box::new(curve_modes));
    }
    if collapsed_degenerate_nan {
        import_lossy.push(DEGENERATE_AXIS_NAN_NOTE.into());
    }
    apply_sketch_shape_path_corners(
        node,
        network,
        input.points,
        &corner_radii,
        any_corner_radius,
        input.is_open,
        import_lossy,
    );
}

fn layer_uses_normalized_points(layer: &Value, native_archive: bool) -> bool {
    native_archive
        || original_id(layer).is_none()
        || layer
            .pointer("/userInfo/com.futureox.design-kernel/geometryUnits")
            .and_then(Value::as_str)
            == Some("normalized")
}

fn layer_has_degenerate_zero_extent_nan(layer: &Value, native_archive: bool) -> bool {
    let class = layer.get("_class").and_then(Value::as_str).unwrap_or("");
    let path_field = |key| {
        layer
            .as_object()
            .and_then(|fields| crate::sketch::path_field(fields, key))
    };
    let is_path_class = matches!(class, "shapePath" | "shape" | "customShape" | "triangle")
        || (matches!(class, "rectangle" | "oval" | "star" | "polygon")
            && (bool_at(layer, "edited") || sketch_bool(path_field("isClosed")) == Some(false)));
    if !is_path_class {
        return false;
    }
    let Some(points) = path_field("points")
        .and_then(Value::as_array)
        .filter(|p| !p.is_empty())
    else {
        return false;
    };
    let frame = layer.get("frame").unwrap_or(&Value::Null);
    let collapse = DegenerateAxisCollapse::from_frame(
        frame,
        layer_uses_normalized_points(layer, native_archive),
    );
    if !collapse.zero_width && !collapse.zero_height {
        return false;
    }
    let mut collapsed = false;
    for pt in points {
        let _ = collapse.decode_xy(pt.get("point").unwrap_or(&Value::Null), &mut collapsed);
        if bool_at(pt, "hasCurveFrom")
            && let Some(handle) = pt.get("curveFrom")
        {
            let _ = collapse.decode_xy(handle, &mut collapsed);
        }
        if bool_at(pt, "hasCurveTo")
            && let Some(handle) = pt.get("curveTo")
        {
            let _ = collapse.decode_xy(handle, &mut collapsed);
        }
        if collapsed {
            return true;
        }
    }
    false
}

// ---------------------------------------------------------------------------
// #7532 — Duplicate native do_objectID inspection & isolated unambiguous repair
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
enum PageSource {
    File(String),
    Inline(usize),
}

struct OrderedPageRef<'a> {
    file_id: String,
    source: PageSource,
    value: &'a Value,
}

#[derive(Clone, Debug)]
struct ObjectOccurrence {
    page_slot: usize,
    layer_path: Vec<usize>,
    class: String,
    ancestor_classes: Vec<String>,
    has_original_id: bool,
    is_flow_home: bool,
}

#[derive(Default)]
struct ReferenceInventory {
    all_known_ids: BTreeSet<String>,
    override_referenced_ids: BTreeSet<String>,
    symbol_linked_ids: BTreeSet<String>,
    flow_referenced_ids: BTreeSet<String>,
    export_referenced_ids: BTreeSet<String>,
    external_or_alias_ids: BTreeSet<String>,
}

struct Reassignment {
    page_slot: usize,
    layer_path: Vec<usize>,
    new_id: String,
}

struct RepairPlan {
    sources: Vec<PageSource>,
    reassignments: Vec<Reassignment>,
}

fn push_upper(set: &mut BTreeSet<String>, raw: &str) {
    if !raw.is_empty() {
        set.insert(raw.to_ascii_uppercase());
    }
}

fn collect_override_name_refs(name: &str, out: &mut BTreeSet<String>) {
    if name.is_empty() {
        return;
    }
    let segments: Vec<&str> = name.split('/').collect();
    for (idx, seg) in segments.iter().enumerate() {
        push_upper(out, seg);
        if idx + 1 == segments.len() {
            if let Some((prefix, _)) = seg.rsplit_once('_') {
                push_upper(out, prefix);
            }
            if let Some((prefix, _)) = seg.split_once('_') {
                push_upper(out, prefix);
            }
        }
    }
}

fn collect_override_value_refs(value: &Value, refs: &mut ReferenceInventory, depth: usize) {
    if depth >= MAX_JSON_WALK_DEPTH {
        return;
    }
    match value {
        Value::String(text) => {
            push_upper(&mut refs.override_referenced_ids, text);
        }
        Value::Array(items) => {
            for item in items {
                collect_override_value_refs(item, refs, depth + 1);
            }
        }
        Value::Object(map) => {
            if let Some(dest) = map.get("destinationArtboardID").and_then(Value::as_str) {
                push_upper(&mut refs.flow_referenced_ids, dest);
                push_upper(&mut refs.override_referenced_ids, dest);
            }
            for item in map.values() {
                collect_override_value_refs(item, refs, depth + 1);
            }
        }
        _ => {}
    }
}

fn collect_legacy_overrides_refs(value: &Value, refs: &mut ReferenceInventory, depth: usize) {
    if depth >= MAX_JSON_WALK_DEPTH {
        return;
    }
    match value {
        Value::String(text) => {
            push_upper(&mut refs.override_referenced_ids, text);
        }
        Value::Array(items) => {
            for item in items {
                collect_legacy_overrides_refs(item, refs, depth + 1);
            }
        }
        Value::Object(map) => {
            for (key, val) in map {
                if !matches!(key.as_str(), "_class" | "overrideName") {
                    collect_override_name_refs(key, &mut refs.override_referenced_ids);
                }
                collect_legacy_overrides_refs(val, refs, depth + 1);
            }
        }
        _ => {}
    }
}

fn collect_prototype_interaction_refs(value: &Value, out: &mut BTreeSet<String>, depth: usize) {
    if depth >= MAX_JSON_WALK_DEPTH {
        return;
    }
    match value {
        Value::String(text) => push_upper(out, text),
        Value::Array(items) => {
            for item in items {
                collect_prototype_interaction_refs(item, out, depth + 1);
            }
        }
        Value::Object(map) => {
            for item in map.values() {
                collect_prototype_interaction_refs(item, out, depth + 1);
            }
        }
        _ => {}
    }
}

fn collect_layer_references(layer: &Value, refs: &mut ReferenceInventory) {
    if let Some(id) = native_id(layer) {
        push_upper(&mut refs.all_known_ids, id);
    }
    let class = layer.get("_class").and_then(Value::as_str).unwrap_or("");
    if matches!(class, "symbolMaster" | "symbolInstance") {
        if let Some(id) = native_id(layer) {
            push_upper(&mut refs.symbol_linked_ids, id);
        }
    }
    if let Some(symbol_id) = layer.get("symbolID").and_then(Value::as_str) {
        push_upper(&mut refs.symbol_linked_ids, symbol_id);
        push_upper(&mut refs.all_known_ids, symbol_id);
    }
    if let Some(shared) = layer
        .get("sharedStyleID")
        .or_else(|| layer.pointer("/style/sharedStyleID"))
        .and_then(Value::as_str)
    {
        push_upper(&mut refs.external_or_alias_ids, shared);
        push_upper(&mut refs.all_known_ids, shared);
    }
    if let Some(alias) = original_id(layer).filter(|s| !s.is_empty()) {
        push_upper(&mut refs.external_or_alias_ids, alias);
        let derived = sketch_id(alias);
        push_upper(&mut refs.external_or_alias_ids, &derived);
        push_upper(&mut refs.all_known_ids, alias);
        push_upper(&mut refs.all_known_ids, &derived);
    }
    if let Some(values) = layer.get("overrideValues").and_then(Value::as_array) {
        for entry in values {
            if let Some(name) = entry.get("overrideName").and_then(Value::as_str) {
                collect_override_name_refs(name, &mut refs.override_referenced_ids);
            }
            if let Some(val) = entry.get("value") {
                collect_override_value_refs(val, refs, 0);
            }
        }
    }
    if let Some(props) = layer.get("overrideProperties").and_then(Value::as_array) {
        for entry in props {
            if let Some(name) = entry.get("overrideName").and_then(Value::as_str) {
                collect_override_name_refs(name, &mut refs.override_referenced_ids);
            }
        }
    }
    if let Some(legacy) = layer.get("overrides").filter(|v| v.is_object()) {
        collect_legacy_overrides_refs(legacy, refs, 0);
    }
    if let Some(dest) = layer
        .pointer("/flow/destinationArtboardID")
        .and_then(Value::as_str)
    {
        push_upper(&mut refs.flow_referenced_ids, dest);
    }
    if bool_at(layer, "isFlowHome") {
        if let Some(id) = native_id(layer) {
            push_upper(&mut refs.flow_referenced_ids, id);
        }
    }
    if let Some(proto) = layer.pointer("/userInfo/com.futureox.design-kernel/prototypeInteractions")
    {
        collect_prototype_interaction_refs(proto, &mut refs.flow_referenced_ids, 0);
    }
    if let Some(included) = layer
        .pointer("/exportOptions/includedLayerIds")
        .and_then(Value::as_array)
    {
        for item in included {
            if let Some(id) = item.as_str() {
                push_upper(&mut refs.export_referenced_ids, id);
            }
        }
    }
}

fn collect_document_references(document: &Value, refs: &mut ReferenceInventory) {
    if let Some(doc_id) = document.get("do_objectID").and_then(Value::as_str) {
        push_upper(&mut refs.external_or_alias_ids, doc_id);
        push_upper(&mut refs.all_known_ids, doc_id);
    }
    if let Some(shared_map) = document
        .pointer("/userInfo/com.futureox.design-kernel/sharedStyleIds")
        .and_then(Value::as_object)
    {
        for (k, v) in shared_map {
            push_upper(&mut refs.external_or_alias_ids, k);
            push_upper(&mut refs.all_known_ids, k);
            if let Some(s) = v.as_str() {
                push_upper(&mut refs.external_or_alias_ids, s);
                push_upper(&mut refs.all_known_ids, s);
            }
        }
    }
    for container in ["layerStyles", "layerTextStyles", "sharedSwatches"] {
        if let Some(objects) = document
            .get(container)
            .and_then(|c| c.get("objects"))
            .and_then(Value::as_array)
        {
            for obj in objects {
                if let Some(id) = native_id(obj) {
                    push_upper(&mut refs.external_or_alias_ids, id);
                    push_upper(&mut refs.all_known_ids, id);
                }
            }
        }
    }
    for container in ["foreignLayerStyles", "foreignTextStyles", "foreignSwatches"] {
        if let Some(entries) = document.get(container).and_then(Value::as_array) {
            for entry in entries {
                for key in ["do_objectID", "remoteStyleID"] {
                    if let Some(id) = entry.get(key).and_then(Value::as_str) {
                        push_upper(&mut refs.external_or_alias_ids, id);
                        push_upper(&mut refs.all_known_ids, id);
                    }
                }
                for nested in ["localSharedStyle", "localSwatch", "remoteSwatch"] {
                    if let Some(id) = entry.get(nested).and_then(native_id) {
                        push_upper(&mut refs.external_or_alias_ids, id);
                        push_upper(&mut refs.all_known_ids, id);
                    }
                }
            }
        }
    }
    if let Some(foreign_symbols) = document.get("foreignSymbols").and_then(Value::as_array) {
        let mut stack: Vec<(&Value, usize)> = Vec::new();
        for entry in foreign_symbols {
            for key in ["symbolMaster", "originalMaster"] {
                if let Some(master) = entry.get(key).filter(|v| v.is_object()) {
                    stack.push((master, 0));
                }
            }
        }
        while let Some((layer, depth)) = stack.pop() {
            collect_layer_references(layer, refs);
            if depth < MAX_TRAVERSAL_DEPTH
                && let Some(children) = layer.get("layers").and_then(Value::as_array)
            {
                for child in children.iter().rev() {
                    stack.push((child, depth + 1));
                }
            }
        }
    }
}

fn resolve_ordered_pages<'a>(
    document: &'a Value,
    page_index: &'a BTreeMap<String, Value>,
) -> Result<Vec<OrderedPageRef<'a>>> {
    let mut ordered = Vec::new();
    if let Some(refs) = document.get("pages").and_then(Value::as_array) {
        for (page_idx, reference) in refs.iter().enumerate() {
            if let Some(raw_ref) = reference.get("_ref").and_then(Value::as_str) {
                let norm = raw_ref.replace('\\', "/");
                let file_id = norm
                    .trim_start_matches("./")
                    .trim_start_matches("pages/")
                    .trim_end_matches(".json");
                let page = page_index
                    .get(file_id)
                    .ok_or_else(|| Error::MissingPart(format!("pages/{file_id}.json")))?;
                ordered.push(OrderedPageRef {
                    file_id: file_id.to_owned(),
                    source: PageSource::File(file_id.to_owned()),
                    value: page,
                });
            } else if reference.get("_class").and_then(Value::as_str) == Some("page") {
                let file_id = reference
                    .get("do_objectID")
                    .and_then(Value::as_str)
                    .filter(|id| !id.is_empty())
                    .map(str::to_owned)
                    .unwrap_or_else(|| format!("page-{page_idx}"));
                ordered.push(OrderedPageRef {
                    file_id,
                    source: PageSource::Inline(page_idx),
                    value: reference,
                });
            } else {
                return Err(Error::MalformedJson("page reference requires _ref".into()));
            }
        }
    }
    if ordered.is_empty() {
        for (file_id, page) in page_index {
            ordered.push(OrderedPageRef {
                file_id: file_id.clone(),
                source: PageSource::File(file_id.clone()),
                value: page,
            });
        }
    }
    Ok(ordered)
}

fn is_valid_shape_group_path_chain(sorted: &[&ObjectOccurrence]) -> bool {
    if sorted.len() < 2 {
        return false;
    }
    let page_slot = sorted[0].page_slot;
    if sorted
        .iter()
        .any(|occ| occ.page_slot != page_slot || occ.layer_path.is_empty())
    {
        return false;
    }
    for pair in sorted.windows(2) {
        let (parent, child) = (pair[0], pair[1]);
        if parent.layer_path.len() >= child.layer_path.len()
            || !child.layer_path.starts_with(&parent.layer_path)
        {
            return false;
        }
    }
    let (leaf, ancestors) = sorted.split_last().expect("at least 2 occurrences");
    if leaf.class != "shapePath" || ancestors.iter().any(|occ| occ.class != "shapeGroup") {
        return false;
    }
    // Every intermediate layer between the outermost colliding shapeGroup and
    // the leaf shapePath must also be a shapeGroup (never across a frame,
    // artboard, group, or symbolMaster boundary).
    let outer_depth = ancestors[0].layer_path.len().saturating_sub(1);
    leaf.ancestor_classes
        .get(outer_depth..)
        .is_some_and(|chain| !chain.is_empty() && chain.iter().all(|c| c == "shapeGroup"))
}

fn mint_isolated_uuid(
    existing_upper: &mut BTreeSet<String>,
    page_id: &str,
    layer_path: &[usize],
    original_upper_id: &str,
) -> String {
    let path_key = layer_path
        .iter()
        .map(usize::to_string)
        .collect::<Vec<_>>()
        .join("/");
    for attempt in 0u64.. {
        let seed = format!(
            "futureox-sketch-import-repair-v1:{page_id}:{path_key}:{original_upper_id}:{attempt}"
        );
        let candidate = sketch_id(&seed);
        if existing_upper.insert(candidate.to_ascii_uppercase()) {
            return candidate;
        }
    }
    unreachable!("SHA-256 UUID space cannot be exhausted")
}

fn analyze_sketch_archive(
    meta: &Value,
    document: &Value,
    page_index: &BTreeMap<String, Value>,
) -> Result<(SketchImportCompatibilityInspection, RepairPlan)> {
    let ordered = resolve_ordered_pages(document, page_index)?;
    let native_archive = matches!(
        meta.get("app").and_then(Value::as_str),
        Some("com.bohemiancoding.sketch3" | "com.bohemiancoding.sketchtool")
    );
    let mut refs = ReferenceInventory::default();
    collect_document_references(document, &mut refs);

    let mut occurrences_by_id: BTreeMap<String, Vec<ObjectOccurrence>> = BTreeMap::new();
    let mut degenerate_zero_extent_nan_path_count = 0usize;

    for (page_slot, page_ref) in ordered.iter().enumerate() {
        let page = page_ref.value;
        collect_layer_references(page, &mut refs);
        push_upper(&mut refs.all_known_ids, &page_ref.file_id);
        let page_has_alias = original_id(page).is_some_and(|s| !s.is_empty());
        occurrences_by_id
            .entry(page_ref.file_id.to_ascii_uppercase())
            .or_default()
            .push(ObjectOccurrence {
                page_slot,
                layer_path: Vec::new(),
                class: "page".into(),
                ancestor_classes: Vec::new(),
                has_original_id: page_has_alias,
                is_flow_home: false,
            });
        if let Some(native) =
            native_id(page).filter(|id| !id.eq_ignore_ascii_case(&page_ref.file_id))
        {
            push_upper(&mut refs.all_known_ids, native);
            occurrences_by_id
                .entry(native.to_ascii_uppercase())
                .or_default()
                .push(ObjectOccurrence {
                    page_slot,
                    layer_path: Vec::new(),
                    class: "page".into(),
                    ancestor_classes: Vec::new(),
                    has_original_id: page_has_alias,
                    is_flow_home: false,
                });
        }

        let mut stack: Vec<(&Value, Vec<usize>, Vec<String>)> = Vec::new();
        if let Some(layers) = page.get("layers").and_then(Value::as_array) {
            for (idx, layer) in layers.iter().enumerate().rev() {
                stack.push((layer, vec![idx], Vec::new()));
            }
        }
        while let Some((layer, path, ancestor_classes)) = stack.pop() {
            collect_layer_references(layer, &mut refs);
            if layer_has_degenerate_zero_extent_nan(layer, native_archive) {
                degenerate_zero_extent_nan_path_count =
                    degenerate_zero_extent_nan_path_count.saturating_add(1);
            }
            let class = layer
                .get("_class")
                .and_then(Value::as_str)
                .unwrap_or("unknown")
                .to_owned();
            if let Some(id) = native_id(layer) {
                occurrences_by_id
                    .entry(id.to_ascii_uppercase())
                    .or_default()
                    .push(ObjectOccurrence {
                        page_slot,
                        layer_path: path.clone(),
                        class: class.clone(),
                        ancestor_classes: ancestor_classes.clone(),
                        has_original_id: original_id(layer).is_some_and(|s| !s.is_empty()),
                        is_flow_home: bool_at(layer, "isFlowHome"),
                    });
            }
            if path.len() < MAX_TRAVERSAL_DEPTH
                && let Some(children) = layer.get("layers").and_then(Value::as_array)
            {
                let mut next_ancestors = ancestor_classes;
                next_ancestors.push(class);
                for (child_idx, child) in children.iter().enumerate().rev() {
                    let mut child_path = path.clone();
                    child_path.push(child_idx);
                    stack.push((child, child_path, next_ancestors.clone()));
                }
            }
        }
    }

    let mut inspection = SketchImportCompatibilityInspection {
        degenerate_zero_extent_nan_path_count,
        ..Default::default()
    };
    let mut reassignments = Vec::new();

    for (upper_id, occurrences) in &occurrences_by_id {
        if occurrences.len() < 2 {
            continue;
        }
        inspection.conflicting_id_count += 1;
        inspection.total_conflicting_objects += occurrences.len();
        for occ in occurrences {
            *inspection
                .object_class_counts
                .entry(occ.class.clone())
                .or_insert(0) += 1;
        }

        let mut sorted: Vec<&ObjectOccurrence> = occurrences.iter().collect();
        sorted.sort_by(|a, b| {
            a.page_slot
                .cmp(&b.page_slot)
                .then_with(|| a.layer_path.len().cmp(&b.layer_path.len()))
                .then_with(|| a.layer_path.cmp(&b.layer_path))
        });

        let mut reasons = BTreeSet::new();
        if upper_id.trim().is_empty() || !is_valid_shape_group_path_chain(&sorted) {
            reasons.insert(SketchDuplicateIdAmbiguity::UnsupportedClassOrHierarchy);
        }
        if refs.override_referenced_ids.contains(upper_id) {
            reasons.insert(SketchDuplicateIdAmbiguity::ReferencedBySymbolOverride);
        }
        if refs.symbol_linked_ids.contains(upper_id)
            || sorted
                .iter()
                .any(|occ| matches!(occ.class.as_str(), "symbolMaster" | "symbolInstance"))
        {
            reasons.insert(SketchDuplicateIdAmbiguity::SymbolLinkage);
        }
        if refs.flow_referenced_ids.contains(upper_id) || sorted.iter().any(|occ| occ.is_flow_home)
        {
            reasons.insert(SketchDuplicateIdAmbiguity::ReferencedByPrototypeFlow);
        }
        if refs.export_referenced_ids.contains(upper_id) {
            reasons.insert(SketchDuplicateIdAmbiguity::ReferencedByExportOrSlice);
        }
        if refs.external_or_alias_ids.contains(upper_id)
            || sorted.iter().any(|occ| occ.has_original_id)
        {
            reasons.insert(SketchDuplicateIdAmbiguity::ReferencedByExternalOrAlias);
        }

        let repairable = reasons.is_empty();
        if repairable {
            inspection.repairable_group_count += 1;
            // Reassign every ancestor shapeGroup in the chain to a fresh
            // collision-free UUID, preserving the leaf shapePath's do_objectID.
            for ancestor in &sorted[..sorted.len() - 1] {
                let page_id = &ordered[ancestor.page_slot].file_id;
                let new_id = mint_isolated_uuid(
                    &mut refs.all_known_ids,
                    page_id,
                    &ancestor.layer_path,
                    upper_id,
                );
                reassignments.push(Reassignment {
                    page_slot: ancestor.page_slot,
                    layer_path: ancestor.layer_path.clone(),
                    new_id,
                });
            }
        } else {
            inspection.ambiguous_group_count += 1;
        }

        if inspection.conflict_groups.len() < MAX_CONFLICT_GROUPS_REPORTED {
            inspection
                .conflict_groups
                .push(SketchDuplicateIdConflictGroup {
                    object_classes: sorted.iter().map(|occ| occ.class.clone()).collect(),
                    occurrence_count: sorted.len(),
                    repairable,
                    ambiguity_reasons: reasons.into_iter().collect(),
                });
        }
    }

    inspection.has_duplicate_id_conflicts = inspection.conflicting_id_count > 0;
    inspection.can_repair_unambiguous = inspection.has_duplicate_id_conflicts
        && inspection.ambiguous_group_count == 0
        && inspection.repairable_group_count == inspection.conflicting_id_count;

    let sources = ordered.into_iter().map(|page| page.source).collect();
    Ok((
        inspection,
        RepairPlan {
            sources,
            reassignments,
        },
    ))
}

fn layer_at_path_mut<'a>(page: &'a mut Value, path: &[usize]) -> Option<&'a mut Value> {
    let mut current = page;
    for &idx in path {
        current = current.get_mut("layers")?.as_array_mut()?.get_mut(idx)?;
    }
    Some(current)
}

fn apply_repair_plan(
    document: &mut Value,
    page_index: &mut BTreeMap<String, Value>,
    plan: &RepairPlan,
    inspection: &SketchImportCompatibilityInspection,
) -> Result<(SketchDuplicateIdRepairSummary, BTreeSet<String>, bool)> {
    let mut modified_file_pages = BTreeSet::new();
    let mut modified_inline_doc = false;

    for reassignment in &plan.reassignments {
        let source = plan
            .sources
            .get(reassignment.page_slot)
            .ok_or_else(|| Error::MalformedJson("repaired page slot out of range".into()))?;
        let page = match source {
            PageSource::File(file_id) => {
                modified_file_pages.insert(file_id.clone());
                page_index
                    .get_mut(file_id)
                    .ok_or_else(|| Error::MissingPart(format!("pages/{file_id}.json")))?
            }
            PageSource::Inline(doc_idx) => {
                modified_inline_doc = true;
                document
                    .get_mut("pages")
                    .and_then(Value::as_array_mut)
                    .and_then(|pages| pages.get_mut(*doc_idx))
                    .ok_or_else(|| Error::MalformedJson("inline page index out of range".into()))?
            }
        };
        let layer = layer_at_path_mut(page, &reassignment.layer_path)
            .and_then(Value::as_object_mut)
            .ok_or_else(|| Error::MalformedJson("repaired layer path not found".into()))?;
        layer.insert(
            "do_objectID".into(),
            Value::String(reassignment.new_id.clone()),
        );
    }

    let summary = SketchDuplicateIdRepairSummary {
        repaired_group_count: inspection.repairable_group_count,
        reassigned_object_count: plan.reassignments.len(),
        object_class_counts: inspection.object_class_counts.clone(),
        conflict_groups: inspection.conflict_groups.clone(),
    };
    Ok((summary, modified_file_pages, modified_inline_doc))
}

/// Inspect a `.sketch` archive for duplicate native `do_objectID` conflicts
/// (with exact object classes, counts, repairability, and structured ambiguity
/// reasons) and degenerate zero-extent normalized NaN paths. Read-only; never
/// mutates the source bytes.
pub fn inspect_sketch_import_compatibility(
    bytes: &[u8],
) -> Result<SketchImportCompatibilityInspection> {
    let files = read_sketch_archive_files(bytes)?;
    let (meta, document, page_index) = parse_sketch_archive_parts(&files)?;
    let (inspection, _) = analyze_sketch_archive(&meta, &document, &page_index)?;
    Ok(inspection)
}

/// Import a `.sketch` archive using explicit host-controlled options.
/// With default options (`repair_unambiguous_duplicate_ids: false`), behaves
/// identically to `import_sketch_report` (rejecting all duplicate native IDs).
/// With `repair_unambiguous_duplicate_ids: true`, repairs ONLY provably
/// unambiguous legacy `shapeGroup` + descendant `shapePath` ID collisions on an
/// isolated in-memory copy and fails closed on ANY ambiguity.
pub fn import_sketch_report_with_options(
    bytes: &[u8],
    options: SketchImportOptions,
) -> Result<SketchImportReport> {
    if !options.repair_unambiguous_duplicate_ids {
        return import_sketch_report(bytes);
    }
    let files = read_sketch_archive_files(bytes)?;
    let (meta, mut document, mut page_index) = parse_sketch_archive_parts(&files)?;
    let (inspection, plan) = analyze_sketch_archive(&meta, &document, &page_index)?;
    if inspection.ambiguous_group_count > 0 {
        return Err(Error::SketchImportRefusal(
            SketchImportRefusal::AmbiguousDuplicateObjectIds {
                inspection: Box::new(inspection),
            },
        ));
    }
    let repair_summary = if inspection.has_duplicate_id_conflicts {
        let (summary, _, _) =
            apply_repair_plan(&mut document, &mut page_index, &plan, &inspection)?;
        Some(summary)
    } else {
        None
    };
    let imported = import_sketch_parts_with_role(
        &files,
        &meta,
        &document,
        &page_index,
        None,
        &Default::default(),
        SketchImportRole::default(),
    )?;
    let mut report = finish_sketch_report(imported)?;
    if let Some(summary) = repair_summary {
        let warning = DUPLICATE_ID_REPAIR_WARNING.to_owned();
        if !report.warnings.contains(&warning) {
            if report.warnings.len() >= MAX_IMPORT_WARNINGS {
                report.warnings.pop();
            }
            report.warnings.push(warning);
        }
        report.duplicate_id_repair = Some(summary);
    }
    Ok(report)
}

/// Generate an isolated repaired `.sketch` archive copy with provably
/// unambiguous duplicate `shapeGroup` + descendant `shapePath` `do_objectID`s
/// reassigned. Fails closed on any ambiguous duplicate IDs and leaves the
/// caller's original bytes untouched.
pub fn repair_sketch_archive_copy(
    bytes: &[u8],
) -> Result<(Vec<u8>, SketchDuplicateIdRepairSummary)> {
    let mut files = read_sketch_archive_files(bytes)?;
    let (meta, mut document, mut page_index) = parse_sketch_archive_parts(&files)?;
    let (inspection, plan) = analyze_sketch_archive(&meta, &document, &page_index)?;
    if inspection.ambiguous_group_count > 0 {
        return Err(Error::SketchImportRefusal(
            SketchImportRefusal::AmbiguousDuplicateObjectIds {
                inspection: Box::new(inspection),
            },
        ));
    }
    if !inspection.has_duplicate_id_conflicts {
        return Ok((bytes.to_vec(), SketchDuplicateIdRepairSummary::default()));
    }
    let (summary, modified_file_pages, modified_inline_doc) =
        apply_repair_plan(&mut document, &mut page_index, &plan, &inspection)?;
    for file_id in modified_file_pages {
        let page = page_index
            .get(&file_id)
            .ok_or_else(|| Error::MissingPart(format!("pages/{file_id}.json")))?;
        let encoded = serde_json::to_vec(page).map_err(|e| Error::MalformedJson(e.to_string()))?;
        files.insert(format!("pages/{file_id}.json"), encoded);
    }
    if modified_inline_doc {
        let encoded =
            serde_json::to_vec(&document).map_err(|e| Error::MalformedJson(e.to_string()))?;
        files.insert("document.json".into(), encoded);
    }
    let entries: Vec<(String, Vec<u8>)> = files.into_iter().collect();
    let repaired = write_sketch_zip(&entries)?;
    Ok((repaired, summary))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn options_reject_unknown_fields_fail_closed() {
        let parsed = SketchImportOptions::from_json(r#"{"repairUnambiguousDuplicateIds":true}"#)
            .expect("valid options");
        assert!(parsed.repair_unambiguous_duplicate_ids);

        let default = SketchImportOptions::from_json("{}").expect("empty object defaults");
        assert!(!default.repair_unambiguous_duplicate_ids);

        let err = SketchImportOptions::from_json(r#"{"unknownFlag":true}"#)
            .expect_err("unknown field must fail closed");
        assert!(matches!(
            err,
            Error::SketchImportRefusal(SketchImportRefusal::InvalidImportOptions)
        ));
    }

    #[test]
    fn degenerate_axis_collapse_only_collapses_nan_on_explicit_zero_normalized_axis() {
        let vertical = DegenerateAxisCollapse::from_frame(&json!({"width": 0, "height": 64}), true);
        let mut collapsed = false;
        assert_eq!(
            vertical.decode_xy(&json!("{NaN, 0.5}"), &mut collapsed),
            (0.0, 0.5)
        );
        assert!(collapsed);

        // Non-zero axis NaN MUST NOT collapse.
        let mut collapsed_y = false;
        let (x, y) = vertical.decode_xy(&json!("{NaN, NaN}"), &mut collapsed_y);
        assert_eq!(x, 0.0);
        assert!(y.is_nan());

        // Infinity on zero axis MUST NOT collapse.
        let mut collapsed_inf = false;
        let (x_inf, y_inf) = vertical.decode_xy(&json!("{inf, 0.5}"), &mut collapsed_inf);
        assert!(x_inf.is_infinite());
        assert_eq!(y_inf, 0.5);
        assert!(!collapsed_inf);

        // Un-normalized coordinates MUST NOT collapse even when width == 0.
        let unnorm = DegenerateAxisCollapse::from_frame(&json!({"width": 0, "height": 64}), false);
        let mut collapsed_unnorm = false;
        let (ux, _) = unnorm.decode_xy(&json!("{NaN, 0.5}"), &mut collapsed_unnorm);
        assert!(ux.is_nan());
        assert!(!collapsed_unnorm);

        // Missing or negative frame extents MUST NOT collapse.
        let missing = DegenerateAxisCollapse::from_frame(&json!({"height": 64}), true);
        let mut collapsed_missing = false;
        let (mx, _) = missing.decode_xy(&json!("{NaN, 0.5}"), &mut collapsed_missing);
        assert!(mx.is_nan());
        assert!(!collapsed_missing);

        let neg = DegenerateAxisCollapse::from_frame(&json!({"width": 0, "height": -1}), true);
        let mut collapsed_neg = false;
        let (nx, _) = neg.decode_xy(&json!("{NaN, 0.5}"), &mut collapsed_neg);
        assert!(nx.is_nan());
        assert!(!collapsed_neg);
    }
}
