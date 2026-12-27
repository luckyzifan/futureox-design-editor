use super::{Error, FigImporter, Node, Value, bool_of, f64_of, positive_axis_scale, str_of};
use crate::scene::Paint;

enum ResolvedRegionStyle {
    LayerDefault(Vec<Paint>),
    ExplicitPaints(Vec<Paint>),
    Missing,
    Duplicate,
    UnresolvedSharedLink,
    InvalidPaints,
    UnrepresentablePaints,
}

impl ResolvedRegionStyle {
    fn concrete_paints(&self) -> Option<&[Paint]> {
        match self {
            Self::LayerDefault(paints) | Self::ExplicitPaints(paints) => Some(paints),
            _ => None,
        }
    }
}

fn paints_equivalent(left: &[Paint], right: &[Paint]) -> bool {
    if left.len() != right.len() {
        return false;
    }
    left.iter().zip(right.iter()).all(|(a, b)| {
        let mut lhs = a.clone();
        let mut rhs = b.clone();
        lhs.id.clear();
        rhs.id.clear();
        lhs == rhs
    })
}

fn resolve_region_style(
    importer: &FigImporter<'_>,
    style_id: u64,
    table: Option<&Vec<Value>>,
    layer: &Node,
) -> ResolvedRegionStyle {
    if style_id == 0 {
        return ResolvedRegionStyle::LayerDefault(layer.fills.clone());
    }
    let mut matches = table
        .into_iter()
        .flatten()
        .filter(|entry| entry["styleID"].as_u64() == Some(style_id));
    let Some(definition) = matches.next() else {
        return ResolvedRegionStyle::Missing;
    };
    if matches.next().is_some() {
        return ResolvedRegionStyle::Duplicate;
    }
    if let Some(link) = definition.get("inheritFillStyleID")
        && !(link["sessionID"].as_u64() == Some(u64::from(u32::MAX))
            && link["localID"].as_u64() == Some(u64::from(u32::MAX)))
    {
        return ResolvedRegionStyle::UnresolvedSharedLink;
    }
    let Some(raw_paints) = definition.get("fillPaints") else {
        return ResolvedRegionStyle::LayerDefault(layer.fills.clone());
    };
    let Some(source_paints) = raw_paints.as_array() else {
        return ResolvedRegionStyle::InvalidPaints;
    };
    let mut discard_notes = Vec::new();
    let paints: Vec<Paint> = source_paints
        .iter()
        .filter_map(|paint| {
            importer.paint_for_node(paint, Some([layer.width, layer.height]), &mut discard_notes)
        })
        .collect();
    if paints.is_empty() && !source_paints.is_empty() {
        return ResolvedRegionStyle::UnrepresentablePaints;
    }
    ResolvedRegionStyle::ExplicitPaints(paints)
}

pub(super) fn styled_mixed_vector(
    importer: &FigImporter<'_>,
    record: &Value,
    notes: &mut Vec<String>,
) -> Result<Option<(Node, Vec<Node>)>, Error> {
    let style_table = record["vectorData"]["styleOverrideTable"].as_array();
    let style_has_fill = |sid: u64| -> bool {
        sid != 0
            && style_table.is_some_and(|table| {
                table.iter().any(|entry| {
                    entry["styleID"].as_u64() == Some(sid) && entry.get("fillPaints").is_some()
                })
            })
    };
    let region_rule = |entry: &Value| {
        if matches!(str_of(entry, "windingRule"), Some("ODD" | "EVENODD")) {
            "evenodd"
        } else {
            "nonzero"
        }
    };
    let Some(entries) = record["fillGeometry"].as_array().filter(|entries| {
        let mixed_winding = entries.iter().any(|entry| region_rule(entry) == "evenodd")
            && entries.iter().any(|entry| region_rule(entry) == "nonzero");
        let styled_multi_region = entries.len() > 1
            && entries
                .iter()
                .any(|entry| style_has_fill(entry["styleID"].as_u64().unwrap_or(0)));
        mixed_winding || styled_multi_region
    }) else {
        return Ok(None);
    };
    if str_of(record, "type") != Some("VECTOR") {
        return Ok(None);
    }
    if bool_of(record, "mask") == Some(true) || record.get("strokeBrushGuid").is_some() {
        return Err(Error::Unsupported(
            "Mixed FIG fill geometry requires an ordinary vector layer".into(),
        ));
    }
    let mixed_winding = entries.iter().any(|entry| region_rule(entry) == "evenodd")
        && entries.iter().any(|entry| region_rule(entry) == "nonzero");
    let source = &record["vectorData"];
    let blob = source["vectorNetworkBlob"]
        .as_u64()
        .and_then(|id| importer.kiwi_blob(id));
    if mixed_winding && blob.is_none() {
        return Err(Error::Malformed(
            "Mixed FIG fill geometry has no source network".into(),
        ));
    }
    let mut without_geometry = record.clone();
    if let Some(fields) = without_geometry.as_object_mut() {
        fields.remove("fillGeometry");
        fields.remove("vectorData");
    }
    let mut layer = importer.node(&without_geometry, notes)?;
    let normalized = source.get("normalizedSize");
    let scale = normalized
        .map(|size| {
            (
                positive_axis_scale(layer.width, f64_of(Some(size), "x")),
                positive_axis_scale(layer.height, f64_of(Some(size), "y")),
            )
        })
        .unwrap_or((1., 1.));
    let decoded = match blob {
        Some(blob) => Some(
            crate::fig_geometry::decode_network_stroke(blob, scale.0, scale.1)
                .map_err(|err| {
                    if crate::fig_geometry::is_nonfinite_coordinate_error(&err) {
                        crate::fig_geometry::format_nonfinite_error(
                            "VECTOR",
                            "vectorData.vectorNetworkBlob",
                            &err,
                        )
                    } else {
                        err
                    }
                })
                .map_err(Error::Malformed)?,
        ),
        None => None,
    };
    if mixed_winding
        && decoded.as_ref().is_some_and(|d| {
            d.region_styles.len() != entries.len() || d.region_windings.len() != entries.len()
        })
    {
        return Err(Error::Unsupported(
            "Mixed FIG fill geometry does not cover every source region".into(),
        ));
    }
    let mut children = Vec::with_capacity(entries.len() + 1);
    let mut commands = 0usize;
    let region_mismatch =
        || Error::Unsupported("Mixed FIG baked fill does not match its source region".into());
    for (index, entry) in entries.iter().enumerate() {
        let baked_style = entry["styleID"].as_u64().unwrap_or(0);
        let (path, rule) = importer
            .baked_geometry(std::slice::from_ref(entry))
            .map_err(|err| contextualize_nonfinite_error("VECTOR", "fillGeometry.commandsBlob", err))?;
        let network_style = decoded
            .as_ref()
            .and_then(|d| d.region_styles.get(index).copied().map(u64::from));
        if mixed_winding
            && let Some(ref d) = decoded
            && d.region_windings[index] != rule
        {
            return Err(region_mismatch());
        }
        commands += path.commands.len();
        if commands > crate::vector_geometry::MAX_COMMANDS {
            return Err(Error::Malformed(
                "FIG baked geometry exceeds its command allowance".into(),
            ));
        }
        let paints = if !mixed_winding || network_style == Some(baked_style) {
            match resolve_region_style(importer, baked_style, style_table, &layer) {
                ResolvedRegionStyle::LayerDefault(p) | ResolvedRegionStyle::ExplicitPaints(p) => p,
                ResolvedRegionStyle::Missing | ResolvedRegionStyle::Duplicate => {
                    notes.push(format!(
                        "mixed FIG fill region {index} has no unique paint style; using layer fills"
                    ));
                    layer.fills.clone()
                }
                ResolvedRegionStyle::UnresolvedSharedLink => {
                    notes.push(format!(
                        "mixed FIG fill region {index} uses inheritFillStyleID; using layer fills"
                    ));
                    layer.fills.clone()
                }
                ResolvedRegionStyle::InvalidPaints => {
                    notes.push(format!(
                        "mixed FIG fill region {index} has invalid fillPaints; using layer fills"
                    ));
                    layer.fills.clone()
                }
                ResolvedRegionStyle::UnrepresentablePaints => {
                    notes.push(format!(
                        "mixed FIG fill region {index} fill cannot be represented; using layer fills"
                    ));
                    layer.fills.clone()
                }
            }
        } else {
            let net_style = network_style.unwrap_or(baked_style);
            let baked_res = resolve_region_style(importer, baked_style, style_table, &layer);
            let net_res = resolve_region_style(importer, net_style, style_table, &layer);
            let equivalent_concrete = match (baked_res.concrete_paints(), net_res.concrete_paints())
            {
                (Some(lhs), Some(rhs)) => paints_equivalent(lhs, rhs),
                _ => false,
            };
            let unoverridden_default =
                baked_style == 0 && matches!(net_res, ResolvedRegionStyle::Missing);
            if equivalent_concrete {
                baked_res
                    .concrete_paints()
                    .map_or_else(|| layer.fills.clone(), ToOwned::to_owned)
            } else if unoverridden_default {
                layer.fills.clone()
            } else if baked_style != 0 && net_style != 0 {
                return Err(region_mismatch());
            } else {
                let display = match (baked_res.concrete_paints(), net_res.concrete_paints()) {
                    (Some(bp), Some(np)) if bp.is_empty() && !np.is_empty() => np.to_vec(),
                    (Some(bp), _) => bp.to_vec(),
                    (None, Some(np)) if !np.is_empty() => np.to_vec(),
                    _ => layer.fills.clone(),
                };
                notes.push(format!(
                    "mixed FIG fill region {index} has ambiguous baked style ({baked_style}) vs network region style ({net_style}); preserved separate geometries via degraded baked display path"
                ));
                display
            }
        };
        let mut fill = crate::facet::sample_node(&format!("{}:region:{index}", layer.id), "vector");
        fill.name = format!("Fill region {}", index + 1);
        fill.width = layer.width;
        fill.height = layer.height;
        fill.fills = paints;
        fill.vector_geometry = Some(
            crate::vector_geometry::VectorGeometry::from_paths(&path, &path, rule)
                .map_err(Error::Malformed)?
                .into(),
        );
        children.push(fill);
    }
    if !layer.strokes.is_empty()
        && let Some(d) = decoded
    {
        let mut stroke =
            crate::facet::sample_node(&format!("{}:region-stroke", layer.id), "vector");
        stroke.name = "Source stroke".into();
        stroke.width = layer.width;
        stroke.height = layer.height;
        stroke.strokes = std::mem::take(&mut layer.strokes);
        stroke.vector_geometry = d.vector_geometry;
        children.push(stroke);
    }
    layer.kind = "group".into();
    layer.fills.clear();
    Ok(Some((layer, children)))
}

pub(super) fn contextualize_nonfinite_error(
    object_type: &str,
    field: &str,
    err: Error,
) -> Error {
    match err {
        Error::Malformed { 0: msg } if crate::fig_geometry::is_nonfinite_coordinate_error(&msg) => {
            Err::<(), String>(crate::fig_geometry::format_nonfinite_error(
                object_type,
                field,
                &msg,
            ))
            .map_err(Error::Malformed)
            .unwrap_err()
        }
        other => other,
    }
}

pub(super) fn apply_vector_fill_geometry(
    importer: &FigImporter<'_>,
    fig_type: &str,
    change: &Value,
    node: &mut Node,
    entries: &[Value],
    untranslated: &mut Vec<String>,
) -> Result<(), Error> {
    let (fill, rule) = match importer.baked_geometry(entries) {
        Ok(baked) => baked,
        Err(Error::Malformed { 0: msg })
            if crate::fig_geometry::is_nonfinite_coordinate_error(&msg) =>
        {
            if fig_type == "VECTOR"
                && change.get("strokeBrushGuid").is_none()
                && (node.vector_geometry.is_some() || node.network.is_some())
            {
                node.bindings.remove("figCornerRoundFallback");
                untranslated.push(
                    "fillGeometry contained nonfinite coordinates; kept editable vectorNetworkBlob geometry"
                        .into(),
                );
                return Ok(());
            }
            return Err(crate::fig_geometry::format_nonfinite_error(
                fig_type,
                "fillGeometry.commandsBlob",
                &msg,
            ))
            .map_err(Error::Malformed);
        }
        Err(err) => return Err(err),
    };
    let corner_fallback = node.bindings.remove("figCornerRoundFallback").is_some();
    let stroke = if change.get("strokeBrushGuid").is_some()
        || fig_type == "BRUSH" && node.strokes.is_empty()
        || corner_fallback
    {
        fill.clone()
    } else if let Some(geometry) = &node.vector_geometry {
        geometry.paths().map_err(Error::Malformed)?.1
    } else if let Some(network) = &node.network {
        network.paths().map_err(Error::Malformed)?.1
    } else if node.strokes.iter().any(|s| s.visible && s.width > 0.) {
        return Err("FIG fill outline has no corresponding stroke path".to_string())
            .map_err(Error::Unsupported);
    } else {
        fill.clone()
    };
    let mut geometry = crate::vector_geometry::VectorGeometry::from_paths(&fill, &stroke, rule)
        .map_err(Error::Malformed)?;
    if fig_type == "VECTOR" && change.get("strokeBrushGuid").is_none() {
        geometry.corner_source = node
            .vector_geometry
            .as_ref()
            .and_then(|g| g.corner_source.clone());
    }
    node.vector_geometry = Some(geometry.into());
    node.network = None;
    Ok(())
}
