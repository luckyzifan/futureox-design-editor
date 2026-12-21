use super::{Error, FigImporter, Node, Value, bool_of, f64_of, positive_axis_scale, str_of};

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
    let Some(entries) = record["fillGeometry"].as_array().filter(|entries| {
        let mixed_winding = entries
            .iter()
            .any(|entry| matches!(str_of(entry, "windingRule"), Some("ODD" | "EVENODD")))
            && entries
                .iter()
                .any(|entry| str_of(entry, "windingRule") == Some("NONZERO"));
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
    let mixed_winding = entries
        .iter()
        .any(|entry| matches!(str_of(entry, "windingRule"), Some("ODD" | "EVENODD")))
        && entries
            .iter()
            .any(|entry| str_of(entry, "windingRule") == Some("NONZERO"));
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
                .map_err(Error::Malformed)?,
        ),
        None => None,
    };
    if mixed_winding
        && decoded
            .as_ref()
            .is_some_and(|d| d.region_styles.len() != entries.len())
    {
        return Err(Error::Unsupported(
            "Mixed FIG fill geometry does not cover every source region".into(),
        ));
    }
    let mut children = Vec::with_capacity(entries.len() + 1);
    let mut commands = 0usize;
    for (index, entry) in entries.iter().enumerate() {
        let style = entry["styleID"].as_u64().unwrap_or(0);
        let (path, rule) = importer.baked_geometry(std::slice::from_ref(entry))?;
        if mixed_winding
            && let Some(ref d) = decoded
            && (u64::from(d.region_styles[index]) != style || d.region_windings[index] != rule)
        {
            return Err(Error::Unsupported(
                "Mixed FIG baked fill does not match its source region".into(),
            ));
        }
        commands += path.commands.len();
        if commands > crate::vector_geometry::MAX_COMMANDS {
            return Err(Error::Malformed(
                "FIG baked geometry exceeds its command allowance".into(),
            ));
        }
        let paints = if style == 0 {
            layer.fills.clone()
        } else {
            let table = source["styleOverrideTable"]
                .as_array()
                .into_iter()
                .flatten();
            let mut matches = table.filter(|entry| entry["styleID"].as_u64() == Some(style));
            let definition = matches
                .next()
                .filter(|_| matches.next().is_none());
            if definition.is_none() {
                notes.push(format!(
                    "mixed FIG fill region {index} has no unique paint style; using layer fills"
                ));
            }
            let mut fallback = definition.is_none();
            if let Some(definition) = definition
                && let Some(link) = definition.get("inheritFillStyleID")
                && !(link["sessionID"].as_u64() == Some(u64::from(u32::MAX))
                    && link["localID"].as_u64() == Some(u64::from(u32::MAX)))
            {
                notes.push(format!(
                    "mixed FIG fill region {index} uses inheritFillStyleID; preserving local fill paints"
                ));
            }
            if fallback {
                layer.fills.clone()
            } else if let Some(raw_paints) = definition.and_then(|d| d.get("fillPaints")) {
                let source_paints = raw_paints.as_array();
                if source_paints.is_none() {
                    notes.push(format!(
                        "mixed FIG fill region {index} has invalid fillPaints; using layer fills"
                    ));
                    fallback = true;
                }
                let source_paints = source_paints.map_or(&[][..], Vec::as_slice);
                let paints: Vec<_> = source_paints
                    .iter()
                    .filter_map(|paint| {
                        importer.paint_for_node(paint, Some([layer.width, layer.height]), notes)
                    })
                    .collect();
                if paints.len() != source_paints.len() {
                    notes.push(format!(
                        "mixed FIG fill region {index} fill cannot be represented; using layer fills"
                    ));
                    fallback = true;
                }
                if fallback { layer.fills.clone() } else { paints }
            } else {
                layer.fills.clone()
            }
        };
        let mut fill =
            crate::facet::sample_node(&format!("{}:region:{index}", layer.id), "vector");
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
