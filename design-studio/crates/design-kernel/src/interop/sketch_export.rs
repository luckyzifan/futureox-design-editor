use super::*;
use std::collections::HashMap;
/// Handles bound by the native source session to existing archive members.
/// The source layer codec can preserve a link without opening its pixels.
pub type SketchImageLinks = BTreeMap<String, (String, [u32; 2])>;

/// Authored `patternTileScale` for an imported tile fill. Modeled whole-pixel
/// cells (`{scale, size}`) only replay their source scale while the fill still
/// carries that imported cell; an edited cell keeps the derived scale.
fn pattern_scale_splice(
    entry: &Value,
    paint: Option<&Paint>,
    images: &ExportedImages,
) -> Option<Value> {
    let Some(record) = entry.as_object() else {
        return Some(entry.clone());
    };
    let size = record.get("size")?.as_array()?;
    let cell = [size.first()?.as_f64()?, size.get(1)?.as_f64()?];
    let paint = paint?;
    if paint.tile.as_ref()?.size != cell {
        return None;
    }
    // A replacement image can retain the old cell while changing its source
    // dimensions. Replay only a scale that still produces that exact cell.
    let scale = record.get("scale")?;
    let factor = scale.as_f64()?;
    let extent = images.image_extent(paint.image.as_deref()?)?;
    (factor.is_finite() && factor > 0. && extent.map(|v| (v * factor).ceil()) == cell)
        .then(|| scale.clone())
}

pub(super) fn export_sketch_layout_grids(
    n: &Node,
    layer: &mut Map<String, Value>,
    lossy: &mut Vec<String>,
) {
    let mut all_grids: Vec<&crate::scene::LayoutGrid> = Vec::new();
    if let Some(grid) = &n.layout_grid {
        all_grids.push(grid);
    }
    all_grids.extend(n.layout_grids.iter());
    if all_grids.is_empty() {
        return;
    }
    if let Some(uniform) = all_grids
        .iter()
        .copied()
        .find(|g| g.axis == "uniform" && g.visible)
        .or_else(|| all_grids.iter().copied().find(|g| g.axis == "uniform"))
    {
        let cell = if uniform.count == 0 {
            uniform.section_size.unwrap_or(8.)
        } else {
            uniform
                .section_size
                .unwrap_or_else(|| uniform.tracks(n.width).first().copied().unwrap_or(8.))
        };
        layer.insert(
            "grid".into(),
            json!({"_class": "simpleGrid", "isEnabled": uniform.visible,
                   "gridSize": cell, "thickGridTimes": 1}),
        );
    }
    let col_grid = all_grids
        .iter()
        .copied()
        .find(|g| g.axis == "column" && g.visible)
        .or_else(|| all_grids.iter().copied().find(|g| g.axis == "column"));
    let row_grid = all_grids
        .iter()
        .copied()
        .find(|g| g.axis == "row" && g.visible)
        .or_else(|| all_grids.iter().copied().find(|g| g.axis == "row"));
    if col_grid.is_some() || row_grid.is_some() {
        let primary = col_grid.or(row_grid).unwrap();
        let extent = if col_grid.is_some() {
            n.width
        } else {
            n.height
        };
        let count = if primary.count == 0 {
            primary.spans(extent).len().clamp(1, 64) as u32
        } else {
            primary.count
        };
        let track = primary
            .section_size
            .filter(|_| primary.alignment.as_deref() != Some("stretch"))
            .unwrap_or_else(|| primary.tracks(extent).first().copied().unwrap_or(1.));
        let (draw_vertical, draw_horizontal, is_enabled, gutter_width, gutter_height) =
            match (col_grid, row_grid) {
                (Some(col), Some(row)) => (
                    col.visible,
                    row.visible,
                    col.visible || row.visible,
                    col.gutter,
                    row.gutter,
                ),
                (Some(col), None) => (true, false, col.visible, col.gutter, 20.),
                (None, Some(row)) => (false, true, row.visible, 0., row.gutter),
                (None, None) => unreachable!(),
            };
        layer.insert(
            "layout".into(),
            json!({"_class": "layoutGrid", "isEnabled": is_enabled,
                   "drawVertical": draw_vertical,
                   "drawHorizontal": draw_horizontal,
                   "drawHorizontalLines": false,
                   "numberOfColumns": count,
                   "columnWidth": track,
                   "gutterWidth": gutter_width,
                   "gutterHeight": gutter_height,
                   "guttersOutside": false,
                   "horizontalOffset": primary.margin}),
        );
    }
    note_lossy(lossy, "layout-grid-color-not-in-sketch-document");
}

pub(super) struct ExportedImages {
    source_links: Option<SketchImageLinks>,
    pub(super) archive_version: u32,
    pub(super) flow_homes: BTreeSet<String>,
    pub(super) font_weight_axes: BTreeMap<String, bool>,
    pub(super) color_settings: Option<ColorSettings>,
    pub(super) entries: Vec<(String, Vec<u8>)>,
    pub(super) seen: std::collections::HashSet<String>,
    uri_cache: HashMap<[u8; 32], (String, Option<[f64; 2]>)>,
}

impl ExportedImages {
    fn image_extent(&self, uri: &str) -> Option<[f64; 2]> {
        if let Some((_, extent)) = self.source_links.as_ref().and_then(|links| links.get(uri)) {
            return (extent[0] > 0 && extent[1] > 0).then(|| extent.map(f64::from));
        }
        data_uri_bytes(uri).and_then(|(_, bytes)| bitmap_extent(&bytes))
    }

    fn image_reference(&mut self, uri: &str) -> Result<Option<(String, Option<[f64; 2]>)>> {
        if let Some(links) = self.source_links.as_ref() {
            if let Some((member, extent)) = links.get(uri) {
                let extent = (extent[0] > 0 && extent[1] > 0).then(|| extent.map(f64::from));
                return Ok(Some((member.clone(), extent)));
            }
            #[cfg(not(target_arch = "wasm32"))]
            if crate::source_bitmap_pixels::is_source(uri) {
                return Err(Error::Unsupported(
                    "The image is outside the current source working set".into(),
                ));
            }
            if data_uri_bytes(uri).is_some() {
                return Err(Error::Unsupported(
                    "New Sketch image references require a source asset transaction".into(),
                ));
            }
            return Ok(None);
        }
        use sha2::Digest;
        let cache_key: Option<[u8; 32]> = if uri.len() >= 1024 {
            let mut key = [0u8; 32];
            key.copy_from_slice(&sha2::Sha256::digest(uri.as_bytes()));
            if let Some(hit) = self.uri_cache.get(&key) {
                return Ok(Some(hit.clone()));
            }
            Some(key)
        } else {
            None
        };
        let Some((_, bytes)) = data_uri_bytes(uri) else {
            return Ok(None);
        };
        let extent = bitmap_extent(&bytes);
        let name = sha1_hex(&bytes);
        let member = format!("images/{name}");
        if self.seen.insert(name) {
            self.entries.push((member.clone(), bytes));
        }
        if let Some(key) = cache_key {
            self.uri_cache.insert(key, (member.clone(), extent));
        }
        Ok(Some((member, extent)))
    }
}

/// Export straight coordinates in the Sketch document's SDR profile. Alpha is
/// coverage; neither the transfer function nor the profile matrix touches it.
/// Only matrix/transfer roundoff (1e-10 encoded channel units) may be snapped at
/// the gamut boundary. Genuine gamut loss and HDR need an explicit conversion
/// workflow, so they fail before any archive is produced.
pub(super) fn hex_to_rgba(value: &str, alpha: f64, settings: ColorSettings) -> Result<Value> {
    if value.starts_with('#') {
        // Keep the existing exact byte/255 path; color::parse uses f32 Pixel
        // for Hex and would perturb already-correct archived SDR coordinates.
        if value.len() != 7 || !value.is_ascii() {
            return Err(Error::Unsupported(format!(
                "Invalid Sketch color `{value}`"
            )));
        }
        let channel = |start| {
            u8::from_str_radix(&value[start..start + 2], 16)
                .map(|v| f64::from(v) / 255.)
                .map_err(|_| Error::Unsupported(format!("Invalid Sketch color `{value}`")))
        };
        return Ok(
            json!({"_class":"color", "red":channel(1)?, "green":channel(3)?,
            "blue":channel(5)?, "alpha":alpha.clamp(0., 1.)}),
        );
    }
    let (source, rgb, intrinsic_alpha) = crate::color::parse(value, settings.document_space)
        .map_err(|reason| Error::Unsupported(format!("Sketch color `{value}`: {reason}")))?;
    if matches!(source, ColorSpace::Pq | ColorSpace::Hlg) {
        return Err(Error::Unsupported(format!(
            "Sketch cannot preserve HDR color `{value}`; use the native format or explicitly tone-map an SDR copy"
        )));
    }
    let rgb = if source == settings.document_space {
        rgb
    } else {
        settings.from_working(settings.to_working(rgb, source), settings.document_space)
    };
    const ROUND_OFF: f64 = 1e-10;
    if rgb
        .iter()
        .any(|v| !v.is_finite() || *v < -ROUND_OFF || *v > 1. + ROUND_OFF)
    {
        return Err(Error::Unsupported(format!(
            "Sketch color `{value}` is outside the target {:?} gamut; no implicit clipping or tone mapping is applied",
            settings.document_space
        )));
    }
    let [red, green, blue] = rgb.map(|v| v.clamp(0., 1.));
    Ok(
        json!({"_class":"color", "red":red, "green":green, "blue":blue,
        "alpha":(intrinsic_alpha * alpha).clamp(0., 1.)}),
    )
}

pub(super) fn data_uri_bytes(uri: &str) -> Option<(String, Vec<u8>)> {
    crate::data_uri::decode_base64(uri)
}

#[cfg(not(target_arch = "wasm32"))]
pub fn data_uri_bytes_public(uri: &str) -> Option<Vec<u8>> {
    data_uri_bytes(uri).map(|(_, bytes)| bytes)
}

#[cfg(not(target_arch = "wasm32"))]
pub fn bitmap_extent_u32(bytes: &[u8]) -> Option<[u32; 2]> {
    let (w, h) = image::ImageReader::new(std::io::Cursor::new(bytes))
        .with_guessed_format()
        .ok()?
        .into_dimensions()
        .ok()?;
    (w > 0 && h > 0).then_some([w, h])
}

pub(super) fn externalize_userinfo_data_images(value: &mut Value, images: &mut ExportedImages) {
    match value {
        Value::String(s) if s.starts_with("data:image/") => {
            if let Some(links) = images.source_links.as_ref() {
                if let Some((member, _)) = links.get(s.as_str()) {
                    *s = format!("sketch-archive://{member}");
                }
            } else if let Some((_, bytes)) = data_uri_bytes(s) {
                let name = sha1_hex(&bytes);
                if images.seen.insert(name.clone()) {
                    images.entries.push((format!("images/{name}"), bytes));
                }
                *s = format!("sketch-archive://images/{name}");
            }
        }
        Value::Array(items) => {
            for item in items {
                externalize_userinfo_data_images(item, images);
            }
        }
        Value::Object(map) => {
            for val in map.values_mut() {
                externalize_userinfo_data_images(val, images);
            }
        }
        _ => {}
    }
}

pub(super) fn sha1_hex(bytes: &[u8]) -> String {
    crate::native_accel::sha1_hex(bytes)
}

pub(super) fn hex(bytes: &[u8]) -> String {
    futureox_design_foundation::hex::encode_lower(bytes)
}

/// Sketch readers expect UUID-shaped object IDs; derive one deterministically
/// from our node id so re-exports stay stable, and stash the original id in
/// userInfo for loss-free round-trips.
pub(super) fn sketch_shared_style_id(id: &str) -> String {
    if futureox_design_foundation::id::is_uuid_shaped(id) {
        id.to_owned()
    } else {
        sketch_id(id)
    }
}

pub(super) fn sketch_id(id: &str) -> String {
    if futureox_design_foundation::id::is_uuid_shaped(id) {
        return id.to_owned();
    }
    use sha2::Digest;
    let d = sha2::Sha256::digest(id.as_bytes());
    let h = hex(&d[..16]);
    format!(
        "{}-{}-{}-{}-{}",
        &h[0..8],
        &h[8..12],
        &h[12..16],
        &h[16..20],
        &h[20..32]
    )
    .to_uppercase()
}

const MATERIALIZED_OVERRIDE_FIELDS: &[&str] = &[
    "width",
    "height",
    "transform",
    "fontSize",
    "textStyle",
    "textRuns",
    "text",
    "radii",
    "cornerRadius",
    "strokes",
    "strokeWeights",
    "effects",
    "layout",
    "sizing",
];

fn materialized_path(prefix: &str, template: &crate::scene::Node) -> String {
    let key = template.component_key.as_deref().unwrap_or(&template.id);
    if prefix.is_empty() {
        key.to_owned()
    } else {
        format!("{prefix}/{key}")
    }
}

fn derive_materialized_children(
    doc: &Document,
    children: &[String],
    template_children: &[String],
    prefix: &str,
    existing: &crate::components::Overrides,
    out: &mut crate::components::Overrides,
    depth: usize,
) {
    if depth > 64 {
        return;
    }
    let mut used = std::collections::BTreeSet::new();
    for (index, child_id) in children.iter().enumerate() {
        let Some(child) = doc.nodes.get(child_id) else {
            continue;
        };
        let (path, template_id) = if let Some(origin) = &child.instance_origin {
            (
                origin.key.clone(),
                doc.nodes.get(&origin.source).map(|_| origin.source.clone()),
            )
        } else {
            let child_key = child.component_key.as_deref().unwrap_or(&child.id);
            let mut matched = None;
            for (i, template_id) in template_children.iter().enumerate() {
                if used.contains(&i) {
                    continue;
                }
                let Some(template) = doc.nodes.get(template_id) else {
                    continue;
                };
                let template_key = template.component_key.as_deref().unwrap_or(&template.id);
                if template_key == child_key || template.id == child.id || template_key == child.id
                {
                    matched = Some(i);
                    break;
                }
            }
            if matched.is_none() {
                for (i, template_id) in template_children.iter().enumerate() {
                    if used.contains(&i) {
                        continue;
                    }
                    if doc
                        .nodes
                        .get(template_id)
                        .is_some_and(|template| template.name == child.name)
                    {
                        matched = Some(i);
                        break;
                    }
                }
            }
            if matched.is_none() && index < template_children.len() && !used.contains(&index) {
                matched = Some(index);
            }
            if let Some(i) = matched {
                used.insert(i);
                let template_id = template_children[i].clone();
                let path = doc
                    .nodes
                    .get(&template_id)
                    .map(|template| materialized_path(prefix, template))
                    .unwrap_or_default();
                (path, Some(template_id))
            } else {
                (String::new(), None)
            }
        };
        let template = template_id.as_deref().and_then(|id| doc.nodes.get(id));
        if let Some(template) = template {
            if !path.is_empty() {
                let child_fields = crate::scene::wire_defaults::materialized(child)
                    .ok()
                    .and_then(|value| value.as_object().cloned())
                    .unwrap_or_default();
                let template_fields = crate::scene::wire_defaults::materialized(template)
                    .ok()
                    .and_then(|value| value.as_object().cloned())
                    .unwrap_or_default();
                for field in MATERIALIZED_OVERRIDE_FIELDS {
                    let (Some(child_value), Some(template_value)) =
                        (child_fields.get(*field), template_fields.get(*field))
                    else {
                        continue;
                    };
                    if child_value == template_value
                        || existing
                            .get(&path)
                            .is_some_and(|fields| fields.contains_key(*field))
                        || out
                            .get(&path)
                            .is_some_and(|fields| fields.contains_key(*field))
                    {
                        continue;
                    }
                    out.entry(path.clone())
                        .or_default()
                        .insert((*field).to_owned(), child_value.clone());
                }
            }
            if !child.children.is_empty() {
                derive_materialized_children(
                    doc,
                    &child.children,
                    &template.children,
                    &path,
                    existing,
                    out,
                    depth + 1,
                );
            }
        } else if !child.children.is_empty() {
            derive_materialized_children(
                doc,
                &child.children,
                &[],
                &path,
                existing,
                out,
                depth + 1,
            );
        }
    }
}

fn derive_materialized_instance_overrides(
    doc: &Document,
    instance_node: &crate::scene::Node,
    master_id: &str,
    existing: &crate::components::Overrides,
) -> crate::components::Overrides {
    let mut out = crate::components::Overrides::new();
    let Some(master) = doc.nodes.get(master_id) else {
        return out;
    };
    if (instance_node.width - master.width).abs() > 1e-6
        || (instance_node.height - master.height).abs() > 1e-6
    {
        let root = out.entry("$root".to_owned()).or_default();
        if (instance_node.width - master.width).abs() > 1e-6
            && !existing
                .get("$root")
                .is_some_and(|fields| fields.contains_key("width"))
        {
            root.insert("width".into(), json!(instance_node.width));
        }
        if (instance_node.height - master.height).abs() > 1e-6
            && !existing
                .get("$root")
                .is_some_and(|fields| fields.contains_key("height"))
        {
            root.insert("height".into(), json!(instance_node.height));
        }
    }
    derive_materialized_children(
        doc,
        &instance_node.children,
        &master.children,
        "",
        existing,
        &mut out,
        0,
    );
    out.retain(|_, fields| !fields.is_empty());
    out
}

pub(super) fn export_paint(
    paint: &Paint,
    images: &mut ExportedImages,
    size: [f64; 2],
) -> Result<Option<Value>> {
    export_source_paint(paint, images, size, None)
}

pub(super) fn export_source_paint(
    paint: &Paint,
    images: &mut ExportedImages,
    size: [f64; 2],
    original: Option<Value>,
) -> Result<Option<Value>> {
    if paint
        .spread_method
        .is_some_and(|spread| spread != crate::scene::GradientSpread::Pad)
    {
        return Err(Error::Unsupported(
            "Sketch export cannot preserve gradient spreadMethod".into(),
        ));
    }
    Ok(match paint.kind.as_str() {
        "solid" if !paint.color.is_empty() => Some(json!({
            "_class": "fill", "isEnabled": paint.visible, "fillType": 0,
            "color": match original {
                Some(color)=>color,
                None=>hex_to_rgba(&paint.color, paint.opacity, images.color_settings.unwrap_or_default())?,
            },
            "noiseIndex": 0, "noiseIntensity": 0., "noiseFillType": 0,
            "patternFillType": 1, "patternTileScale": 1.,
            "contextSettings": {"_class": "graphicsContextSettings",
                                 "blendMode": blend_code(&paint.blend), "opacity": 1.,
                                 "isProgressive": false}
        })),
        "linear" | "radial" | "angular" | "diamond" => {
            // Sketch stores gradient anchors as "{x, y}" point strings.
            let radial_matrix = paint.transform.unwrap_or_default();
            let (from, to) = if paint.kind == "radial" {
                let center = radial_matrix.point(crate::math::Point::new(0.5, 0.5));
                let edge = radial_matrix.point(crate::math::Point::new(1., 0.5));
                ([center.x, center.y], [edge.x, edge.y])
            } else if matches!(paint.kind.as_str(), "angular" | "diamond") {
                let (sin, cos) = paint.angle.to_radians().sin_cos();
                let center = radial_matrix.point(crate::math::Point::new(0.5, 0.5));
                let edge =
                    radial_matrix.point(crate::math::Point::new(0.5 + 0.5 * cos, 0.5 + 0.5 * sin));
                ([center.x, center.y], [edge.x, edge.y])
            } else if let Some(matrix) = paint.transform {
                let inverse = matrix
                    .inverse()
                    .map_err(|e| Error::Unsupported(e.to_string()))?;
                let (a, b, c) = (inverse.0[0], inverse.0[2], inverse.0[4]);
                let norm = a * a + b * b;
                let d = [a / norm, b / norm];
                let t = (a + b) * 0.5 + c;
                let p = [0.5 - t * d[0], 0.5 - t * d[1]];
                (p, [p[0] + d[0], p[1] + d[1]])
            } else {
                let (sin, cos) = paint.angle.to_radians().sin_cos();
                let length = cos.abs() + sin.abs();
                (
                    [0.5 - cos * length * 0.5, 0.5 - sin * length * 0.5],
                    [0.5 + cos * length * 0.5, 0.5 + sin * length * 0.5],
                )
            };
            let from = format!("{{{}, {}}}", from[0], from[1]);
            let to = format!("{{{}, {}}}", to[0], to[1]);
            let ellipse_length = if paint.kind == "radial" {
                let primary = crate::math::Point::new(
                    radial_matrix.0[0] * size[0],
                    radial_matrix.0[1] * size[1],
                );
                let perpendicular = crate::math::Point::new(
                    radial_matrix.0[2] * size[0],
                    radial_matrix.0[3] * size[1],
                );
                if primary.length() > 0. {
                    perpendicular.length() / primary.length()
                } else {
                    1.
                }
            } else {
                0.
            };
            let stops: Vec<Value> = paint
                .stops
                .iter()
                .map(|s| -> Result<Value> {
                    Ok(json!({
                        "_class": "gradientStop", "position": s.offset,
                        "color": hex_to_rgba(&s.color, 1.0, images.color_settings.unwrap_or_default())?
                    }))
                })
                .collect::<Result<Vec<_>>>()?;
            let gradient_type = match paint.kind.as_str() {
                "radial" => 1,
                "angular" => 2,
                "diamond" => 1,
                _ => 0,
            };
            let mut gradient = json!({"_class": "gradient", "from": from, "to": to, "elipseLength": ellipse_length,
                "stops": stops, "gradientType": gradient_type});
            if let Some(mode) = paint.color_interpolation {
                gradient["colorInterpolation"] = json!(match mode {
                    crate::scene::GradientInterpolation::Rgb => 0,
                    crate::scene::GradientInterpolation::Oklab => 1,
                    crate::scene::GradientInterpolation::Oklch => 2,
                });
            }
            Some(json!({
                "_class": "fill", "isEnabled": paint.visible, "fillType": 1,
                "gradient": gradient,
                "contextSettings": {"_class": "graphicsContextSettings",
                                     "blendMode": blend_code(&paint.blend), "opacity": paint.opacity.clamp(0., 1.),
                                     "isProgressive": false}
            }))
        }
        "mesh" => {
            for point in &paint
                .mesh
                .as_deref()
                .ok_or_else(|| Error::Unsupported("Missing mesh points".into()))?
                .points
            {
                hex_to_rgba(
                    &point.color,
                    point.opacity,
                    images.color_settings.unwrap_or_default(),
                )?;
            }
            let uri = crate::mesh_gradient::rasterize_mesh_png_data_uri(
                paint,
                images.color_settings,
                192,
                192,
            )
            .map_err(Error::Unsupported)?;
            if images.source_links.is_some() {
                return Err(Error::Unsupported(
                    "New Sketch image references require a source asset transaction".into(),
                ));
            }
            let (_, bytes) = data_uri_bytes(&uri)
                .ok_or_else(|| Error::Unsupported("Invalid baked mesh PNG".into()))?;
            let name = sha1_hex(&bytes);
            if images.seen.insert(name.clone()) {
                images.entries.push((format!("images/{name}"), bytes));
            }
            Some(json!({
                "_class": "fill", "isEnabled": paint.visible, "fillType": 4,
                "color": hex_to_rgba("#000000", 1., images.color_settings.unwrap_or_default())?,
                "image": {"_class": "MSJSONFileReference", "_ref_class": "MSImageData", "_ref": format!("images/{name}")},
                "noiseIndex": 0, "noiseIntensity": 0., "noiseFillType": 0,
                "patternFillType": 2, "patternTileScale": 1.,
                "contextSettings": {"_class": "graphicsContextSettings", "blendMode": blend_code(&paint.blend), "opacity": paint.opacity.clamp(0., 1.), "isProgressive": false}
            }))
        }
        "image" => {
            if paint.transform.is_some_and(|t| t != Transform::default()) || paint.adjust.is_some()
            {
                return Err(Error::Unsupported("Sketch cannot preserve image transform/adjust; save FD or explicitly bake the image".into()));
            }
            let Some(uri) = paint.image.as_deref() else {
                return Ok(None);
            };
            let Some((member, extent)) = images.image_reference(uri)? else {
                return Ok(None);
            };
            let pattern_scale = if paint.tile.as_ref().is_some_and(|t| t.is_active()) {
                sketch_pattern_scale(paint, extent).ok_or_else(|| {
                    Error::Unsupported(
                        "Sketch cannot preserve pattern spacing/offset/stagger".into(),
                    )
                })?
            } else {
                1.
            };
            // Inverse of the import mapping: tiling (Paint.tile) archives as
            // Tile(0) with a uniform authored cell scale; otherwise fit picks
            // Fill(1)/Stretch(2)/Fit(3). Never replay a stale imported scale
            // over an edited, modeled tile size.
            let pattern_fill_type = if paint.tile.as_ref().is_some_and(|t| t.is_active()) {
                0
            } else {
                match paint.fit.as_str() {
                    "stretch" => 2,
                    "contain" => 3,
                    _ => 1,
                }
            };
            Some(json!({
                "_class": "fill", "isEnabled": paint.visible, "fillType": 4,
                "color": hex_to_rgba("#000000", 1., images.color_settings.unwrap_or_default())?,
                "image": {"_class": "MSJSONFileReference", "_ref_class": "MSImageData", "_ref": member},
                "noiseIndex": 0, "noiseIntensity": 0., "noiseFillType": 0,
                "patternFillType": pattern_fill_type, "patternTileScale": pattern_scale,
                "contextSettings": {"_class": "graphicsContextSettings", "blendMode": blend_code(&paint.blend), "opacity": paint.opacity.clamp(0., 1.), "isProgressive": false}
            }))
        }
        // Dynamic `kind:"pattern"` paints reference a source subtree that a
        // Sketch archive cannot keep live. Dropping the fill turns a visible
        // layer transparent, so refuse instead of exporting an empty style.
        "pattern" => {
            return Err(Error::Unsupported(
                "Sketch export cannot preserve a dynamic pattern fill; export FIG or flatten the pattern first"
                    .into(),
            ));
        }
        _ => None,
    })
}

// ---------------------------------------------------------------------------
// export-side gap closures (mapping tables from the Sketch JSON dictionary
// and the fig2sketch sketchformat sources)
// ---------------------------------------------------------------------------

/// `Some(true)` preserves the native Sketch ramp. Other progressive
/// effects use a portable projection and keep their authored model in the
/// round-trip receipt.
pub(super) fn attach_sketch_progressive_background(
    blur: &mut Value,
    effect: &Effect,
    size: [f64; 2],
) -> Option<bool> {
    let gradient = effect.gradient_blur.as_ref()?;
    if !(size[0] > 0. && size[1] > 0. && size.iter().all(|value| value.is_finite())) {
        return None;
    }
    if let Some(ramp) = &gradient.sketch {
        let point = |value: [f64; 2]| format!("{{{}, {}}}", value[0] / size[0], value[1] / size[1]);
        let stops = ramp.stops.iter().map(|stop| json!({
            "_class": "gradientStop", "position": stop.offset,
            "color": {"_class": "color", "red": 1., "green": 1., "blue": 1., "alpha": stop.strength},
        })).collect::<Vec<_>>();
        blur["isProgressive"] = json!(true);
        blur["radius"] = json!(effect.radius);
        blur["gradient"] = json!({
            "_class": "gradient", "colorInterpolation": 0,
            "gradientType": if ramp.shape == crate::scene::BlurRampShape::Radial { 1 } else { 0 },
            "elipseLength": ramp.ellipse,
            "from": point(gradient.start), "to": point(gradient.end), "stops": stops,
        });
        return Some(true);
    }
    let max_count = gradient.start_count.max(gradient.end_count);
    let radius = effect.backdrop_radius();
    if !(max_count.is_finite()
        && gradient.start_count >= 0.
        && gradient.end_count >= 0.
        && radius.is_finite()
        && radius >= 0.)
    {
        return None;
    }
    if radius == 0. || max_count <= 1. {
        // The strength curve leaves the backdrop sharp at both endpoints
        // and between them. Sketch's radius-zero blur can still desaturate.
        blur["radius"] = json!(0.);
        return Some(false);
    }
    let normalize = |point: [f64; 2]| [point[0] / size[0], point[1] / size[1]];
    let from = normalize(gradient.start);
    let to = normalize(gradient.end);
    if !from.iter().chain(to.iter()).all(|value| value.is_finite()) {
        return None;
    }
    let point = |value: [f64; 2]| format!("{{{}, {}}}", value[0], value[1]);
    let stop = |position: f64, alpha: f64| {
        json!({
            "_class": "gradientStop", "position": position,
            "color": {"_class": "color", "red": 0., "green": 0., "blue": 0., "alpha": alpha}
        })
    };
    blur["isProgressive"] = json!(true);
    blur["radius"] = json!(radius);
    blur["gradient"] = json!({
        "_class": "gradient", "gradientType": 0, "elipseLength": 0.,
        "from": point(from), "to": point(to),
        "stops": [stop(0., gradient.start_count / max_count), stop(1., gradient.end_count / max_count)]
    });
    Some(false)
}

pub(super) fn sketch_blur_with_progressive(
    effect: &Effect,
    size: [f64; 2],
    settings: ColorSettings,
) -> (Value, Option<bool>) {
    let mut blur = sketch_blur_value(effect, settings);
    let progressive = if effect.kind == "background-blur"
        || effect
            .gradient_blur
            .as_ref()
            .is_some_and(|gradient| gradient.sketch.is_some())
    {
        attach_sketch_progressive_background(&mut blur, effect, size)
    } else {
        None
    };
    (blur, progressive)
}

/// Effects whose authored model differs from what native Sketch fields can
/// reproduce on reopen. A non-Sketch `background-blur` renders with the Figma
/// tent model, while a native Sketch backdrop blur replays a wider Gaussian;
/// without the original receipt the reopened document silently changes blur.
pub(super) fn effect_needs_legacy_model(effect: &Effect) -> bool {
    effect.kind == "blur"
        || effect.glass.is_some()
        || (effect.kind == "background-blur"
            && (!effect.sketch_backdrop || effect.gradient_blur.is_some()))
}

pub(super) struct SketchStyleParts {
    borders: Vec<Value>,
    shadows: Vec<Value>,
    inner_shadows: Vec<Value>,
    blur: Value,
    additional_blurs: Vec<Value>,
    border_options: Value,
}

/// Kernel strokes/effects → Sketch border/shadow/blur parts. Shared by the
/// layer exporter and the document-level layerStyles container, so a shared
/// style archives exactly what a layer with the same parts would. The
/// returned borderOptions carry the dash/cap/join of the first stroke —
/// Sketch keeps them per style, not per border.
pub(super) fn export_style_parts(
    strokes: &[crate::scene::Stroke],
    effects: &[Effect],
    lossy: &mut Vec<String>,
    images: &mut ExportedImages,
    size: [f64; 2],
    writes_modern_blurs: bool,
    world: Transform,
) -> Result<SketchStyleParts> {
    let settings = images.color_settings.unwrap_or_default();
    // Native gradients share the fill encoding, including strict HDR/gamut
    // admission. Unsupported border carriers still reject instead of falling
    // back to an unrelated solid color, including when the stroke is hidden.
    if let Some(stroke) = strokes.iter().find(|stroke| {
        !matches!(
            stroke.paint.kind.as_str(),
            "solid" | "linear" | "radial" | "angular"
        )
    }) {
        return Err(Error::Unsupported(format!(
            "Sketch export cannot preserve {} stroke paints; use the native format instead",
            stroke.paint.kind
        )));
    }
    let mut borders: Vec<Value> = strokes
        .iter()
        .map(|s| -> Result<Value> {
            if s.paint.kind != "solid" {
                let mut paint = s.paint.clone(); paint.visible = true;
                let mut border = export_paint(&paint, images, size)?.ok_or_else(||Error::Unsupported("Sketch border paint".into()))?;
                border["_class"]=json!("border");border["isEnabled"]=json!(s.visible&&s.paint.visible);
                border["thickness"]=json!(s.width);
                border["position"]=json!(match s.align.as_str(){"inside"=>1,"outside"=>2,_=>0});
                return Ok(border);
            }
            Ok(json!({
                "_class": "border", "isEnabled": s.visible && s.paint.visible, "thickness": s.width,
                "position": match s.align.as_str() { "inside" => 1, "outside" => 2, _ => 0 },
                "fillType": 0,
                "color": hex_to_rgba(&s.paint.color, 1., settings)?,
                "contextSettings": {"_class": "graphicsContextSettings",
                                      "blendMode": blend_code(&s.paint.blend), "opacity": s.paint.opacity.clamp(0.,1.), "isProgressive": false}
            }))
        })
        .collect::<Result<Vec<_>>>()?;
    for (border, stroke) in borders.iter_mut().zip(strokes) {
        if let Some(weights) = stroke.side_weights.as_deref() {
            write_sketch_sides(border, *weights, stroke.width);
        }
    }
    // Dash/cap/join live on the style's borderOptions in Sketch (one set
    // shared by every border); kernel strokes each own them, so mixed sets
    // are reported instead of silently collapsed.
    let cap_code = |cap: &str| match cap {
        "round" => 1,
        "square" => 2,
        _ => 0,
    };
    let join_code = |join: &str| match join {
        "round" => 1,
        "bevel" => 2,
        _ => 0,
    };
    let dash_pattern = |dash: &str| -> Value {
        Value::Array(
            dash.split(|c: char| c == ',' || c.is_whitespace())
                .filter(|s| !s.is_empty())
                .filter_map(|v| v.parse::<f64>().ok())
                .map(|v| json!(v))
                .collect(),
        )
    };
    let border_options = match strokes.first() {
        Some(first) => {
            if strokes
                .iter()
                .any(|s| s.cap != first.cap || s.join != first.join || s.dash != first.dash)
            {
                note_lossy(lossy, "border-options-mixed-per-stroke");
            }
            if strokes
                .iter()
                .any(|s| s.start_marker != first.start_marker || s.end_marker != first.end_marker)
            {
                note_lossy(lossy, "border-markers-mixed-per-stroke");
            }
            if strokes.iter().any(|s| s.dash_offset != 0.) {
                note_lossy(lossy, "border-dash-offset-omitted");
            }
            if strokes
                .iter()
                .any(|s| s.center_dashes != first.center_dashes)
            {
                note_lossy(lossy, "border-center-dashes-mixed-per-stroke");
            }
            if strokes
                .iter()
                .any(|stroke| (stroke.miter_limit - first.miter_limit).abs() > 1e-9)
            {
                note_lossy(lossy, "border-miter-limit-mixed-per-stroke");
            }
            let mut options = json!({"_class": "borderOptions",
                   "lineCapStyle": cap_code(&first.cap), "lineJoinStyle": join_code(&first.join),
                   "dashPattern": dash_pattern(&first.dash),
                   "centerDashes": first.center_dashes,
                   "startMarkerType": marker_code(first.start_marker, lossy),
                   "endMarkerType": marker_code(first.end_marker, lossy),
                   "windingRule": 0});
            options["miterLimit"] = sketch_miter_json(first.miter_limit);
            options
        }
        None => json!({"_class": "borderOptions", "lineCapStyle": 0, "lineJoinStyle": 0,
                       "dashPattern": [], "startMarkerType": 0, "endMarkerType": 0,
                       "miterLimit": 10, "windingRule": 0}),
    };
    // Ordinary `.fd` outer shadows keep a canvas-space light direction, while
    // Sketch interprets both layer and ancestor flips/rotations on a layer's
    // shadow offset. Convert back to the exported layer's local space so a
    // mirrored parent does not reverse the shadow. Native Sketch shadows
    // already carry a layer-space offset and stay untouched.
    let shadow_offset = |e: &Effect| -> (f64, f64) {
        if e.kind != "shadow" || e.sketch_shadow_offset {
            return (e.x, e.y);
        }
        let [a, b, c, d, _, _] = world.0;
        // Positive axis-aligned scale already cancels exactly. Preserve the
        // authored offset bits instead of round-tripping through a determinant.
        if b == 0. && c == 0. && a > 0. && d > 0. {
            return (e.x, e.y);
        }
        let world_offset = world.shadow_offset(e.x, e.y);
        let determinant = a * d - b * c;
        if !determinant.is_finite() || determinant.abs() < 1e-12 {
            return (e.x, e.y);
        }
        (
            (d * world_offset.x - c * world_offset.y) / determinant,
            (-b * world_offset.x + a * world_offset.y) / determinant,
        )
    };
    // Shadow alpha lives in the color payload; kernel keeps it separately
    // in Effect.opacity, so export multiplies it back into the color.
    let shadow_json = |e: &Effect| -> Result<Value> {
        // Native Sketch uses `_class: innerShadow` for inner shadows. `_class: shadow`
        // is an outer shadow, including when a fixture author meant the other kind.
        let class = if e.kind == "inner-shadow" {
            "innerShadow"
        } else {
            "shadow"
        };
        let (offset_x, offset_y) = shadow_offset(e);
        let is_inner = e.kind == "inner-shadow";
        Ok(
            json!({"_class": class, "isEnabled": e.visible, "isInnerShadow": is_inner,
                "blurRadius": e.radius,
                "offsetX": offset_x, "offsetY": offset_y, "spread": e.spread,
                "color": hex_to_rgba(&e.color, e.opacity.clamp(0., 1.), settings)?,
                "contextSettings": {"_class": "graphicsContextSettings", "blendMode": blend_code(e.effective_blend()), "opacity": 1., "isProgressive": false}}),
        )
    };
    let mut shadows: Vec<Value> = effects
        .iter()
        .filter(|e| e.kind == "shadow")
        .rev()
        .map(shadow_json)
        .collect::<Result<Vec<_>>>()?;
    let inner_shadows: Vec<Value> = effects
        .iter()
        .filter(|e| e.kind == "inner-shadow")
        .map(shadow_json)
        .collect::<Result<Vec<_>>>()?;
    // Sketch 2026 reads inner shadows from `style.shadows[]` marked with
    // `_class: "shadow"` + `isInnerShadow: true` when modern `blurs[]` are
    // present, while legacy Sketch readers read `style.innerShadows[]`.
    // Dual-write inner shadows into `shadows[]` for modern styles so both
    // Sketch 2026 and legacy archives preserve inner shadows (#4653).
    if writes_modern_blurs && !inner_shadows.is_empty() {
        for inner in &inner_shadows {
            let mut modern = inner.clone();
            if let Some(obj) = modern.as_object_mut() {
                obj.insert("_class".into(), json!("shadow"));
            }
            shadows.push(modern);
        }
    }
    // The legacy dictionary mirrors the first blur. Only styles with a
    // modern array can carry the rest of an existing glass blur stack.
    let preserves_stack = writes_modern_blurs && effects.iter().any(|e| e.glass.is_some());
    let mut blur = None;
    let mut additional_blurs = Vec::new();
    for e in effects {
        let mut progressive = None;
        if is_sketch_blur(e) {
            if blur.is_none() {
                match e.kind.as_str() {
                    "glass" if e.glass.is_some() => note_lossy(
                        lossy,
                        "glass-native-depth-and-lighting-projection;authored-optics-retained",
                    ),
                    "glass" => note_lossy(lossy, "effect-glass->gaussian(refraction-lost)"),
                    _ => {}
                }
                let (part, exported) = sketch_blur_with_progressive(e, size, settings);
                blur = Some(part);
                progressive = exported;
            } else if preserves_stack {
                let (part, exported) = sketch_blur_with_progressive(e, size, settings);
                additional_blurs.push(modern_blur(part));
                progressive = exported;
            } else {
                note_lossy(lossy, "effect-multiple-blurs-collapsed");
            }
        }
        match progressive {
            Some(false) => note_lossy(
                lossy,
                "progressive-background-blur-portable-sketch-keeps-filter-support",
            ),
            Some(true) => {}
            None if matches!(e.kind.as_str(), "texture" | "gradient-blur")
                || e.texture.is_some()
                || e.gradient_blur.is_some() =>
            {
                note_lossy(lossy, &format!("effect-{}-omitted", e.kind));
            }
            None => {}
        }
    }
    let blur = blur.unwrap_or_else(|| {
        json!({
            "_class": "blur", "isEnabled": false, "center": "{0.5, 0.5}",
            "motionAngle": 0., "radius": 0., "saturation": 1., "type": 0
        })
    });
    Ok(SketchStyleParts {
        borders,
        shadows,
        inner_shadows,
        blur,
        additional_blurs,
        border_options,
    })
}

/// Integer limits stay integers so a Sketch `10` does not become `10.0`.
pub(super) fn sketch_miter_json(limit: f64) -> Value {
    let nearest = limit.round();
    if limit.is_finite() && (limit - nearest).abs() <= 1e-6 && nearest.abs() <= i64::MAX as f64 {
        Value::Number((nearest as i64).into())
    } else {
        serde_json::Number::from_f64(limit)
            .map(Value::Number)
            .unwrap_or(json!(4))
    }
}

/// Record a downgrade note once; the exporter writes the collected list into
/// userInfo so the importer can surface honest round-trip warnings.
pub(super) fn note_lossy(lossy: &mut Vec<String>, note: &str) {
    if !lossy.iter().any(|n| n == note) {
        lossy.push(note.to_string());
    }
}

const PASS_THROUGH_GROUP_NOTE: &str = "group-pass-through-isolated-in-sketch";
/// Keep the complete structured note below the 160-character cap applied by
/// both the report collector and import warning aggregation.
const MAX_EXPORT_LOSSY_NOTE_CHARS: usize = 160;
const MAX_PASS_THROUGH_GROUP_NAME_CHARS: usize = 40;

fn collect_pass_through_descendant_blends(
    doc: &Document,
    node: &Node,
    modes: &mut BTreeSet<String>,
) {
    let mut pending: Vec<&str> = node.children.iter().map(String::as_str).collect();
    while let Some(id) = pending.pop() {
        let Some(child) = doc.nodes.get(id) else {
            continue;
        };
        if child.blend != "normal" && child.blend != "pass-through" {
            modes.insert(child.blend.clone());
        }
        pending.extend(child.children.iter().map(String::as_str));
    }
}

fn pass_through_group_name(name: &str) -> String {
    let mut out = String::new();
    let mut count = 0usize;
    for ch in name.trim_start().chars() {
        if ch.is_control() {
            if !out.is_empty() && !out.ends_with(' ') && count < MAX_PASS_THROUGH_GROUP_NAME_CHARS {
                out.push(' ');
                count += 1;
            }
            continue;
        }
        if count >= MAX_PASS_THROUGH_GROUP_NAME_CHARS {
            break;
        }
        out.push(ch);
        count += 1;
    }
    out.trim_end().to_owned()
}

/// Name the affected group and descendant blend modes so the reopened
/// appearance change is attributable before the user relies on the archive.
fn pass_through_group_note(name: &str, modes: &BTreeSet<String>) -> String {
    let group = pass_through_group_name(name);
    let overhead =
        PASS_THROUGH_GROUP_NOTE.len() + ":blends=".len() + ":group=".len() + group.chars().count();
    let budget = MAX_EXPORT_LOSSY_NOTE_CHARS.saturating_sub(overhead);
    let modes: Vec<&str> = modes.iter().map(String::as_str).collect();
    let mut listed: Vec<&str> = Vec::new();
    let mut used = 0usize;
    for (index, mode) in modes.iter().enumerate() {
        let separator = if listed.is_empty() { 0 } else { 1 };
        // Reserve room for a possible `,+N` suffix so the note never
        // overflows its cap and loses the group name.
        let more_reserve = if index + 1 < modes.len() { 5 } else { 0 };
        if used + separator + mode.len() + more_reserve > budget {
            break;
        }
        used += separator + mode.len();
        listed.push(*mode);
    }
    let mut blends = listed.join(",");
    if listed.len() < modes.len() {
        if !blends.is_empty() {
            blends.push(',');
        }
        blends.push('+');
        blends.push_str(&(modes.len() - listed.len()).to_string());
    }
    format!("{PASS_THROUGH_GROUP_NOTE}:blends={blends}:group={group}")
}

/// Canonical native masks for the shared anchor subset. Center has no exact
/// legacy mapping (mask 5 preserves proportional center, not a fixed offset).
pub(super) fn constraint_axis_bits(anchor: crate::layout::Anchor, lossy: &mut Vec<String>) -> u64 {
    use crate::layout::Anchor;
    match anchor {
        Anchor::Start => 1,
        Anchor::End => 4,
        Anchor::Stretch => 2,
        Anchor::Scale => 7,
        Anchor::Center => {
            note_lossy(lossy, "constraint-center->scale");
            7
        }
    }
}

pub(super) fn flex_justify(align: crate::layout::Align, lossy: &mut Vec<String>) -> i64 {
    use crate::layout::Align;
    match align {
        Align::Start => 0,
        Align::Center | Align::UnsafeCenter => 1,
        Align::End | Align::UnsafeEnd => 2,
        Align::SpaceBetween => 3,
        Align::SpaceAround => 4,
        Align::SpaceEvenly => 5,
        Align::Stretch | Align::Baseline => {
            note_lossy(lossy, "stack-justify-stretch->start");
            0
        }
    }
}

/// Sketch 2026.3 uses 3 for cross-axis stretch and rejects it when wrapping
/// is enabled. The native fallback continues to use None (5).
pub(super) fn flex_align(align: crate::layout::Align, wrap: bool, lossy: &mut Vec<String>) -> i64 {
    use crate::layout::Align;
    match align {
        Align::Start => 0,
        Align::Center | Align::UnsafeCenter => 1,
        Align::End | Align::UnsafeEnd => 2,
        Align::Stretch if !wrap => 3,
        _ => {
            note_lossy(lossy, "stack-align-not-supported");
            5
        }
    }
}

/// Sketch File Format BooleanOperation codes; -1 is no operand operation.
pub(super) fn boolean_code(op: crate::boolean::Operation) -> i64 {
    match op {
        crate::boolean::Operation::Union => 0,
        crate::boolean::Operation::Subtract => 1,
        crate::boolean::Operation::Exclude => 3,
        crate::boolean::Operation::Intersect => 2,
        crate::boolean::Operation::CompoundNonzero | crate::boolean::Operation::CompoundEvenodd => {
            -1
        }
    }
}

/// A contour whose edges already walk the vertices in order. Closed rings and
/// open chains are the only topologies a Sketch shapePath can store without
/// dropping handles. An open chain is not a broken closed ring.
pub(super) fn sequential_contour(net: &crate::scene::Network, closed: bool) -> bool {
    let count = net.vertices.len();
    if count == 0 || (!closed && count < 2) {
        return false;
    }
    let expected = if closed { count } else { count - 1 };
    net.edges.len() == expected
        && net.edges.iter().enumerate().all(|(i, edge)| {
            let next = (i + 1) % count;
            edge.from == net.vertices[i].id && edge.to == net.vertices[next].id
        })
}

/// One authored contour extracted from a branched or multi-contour network.
/// `source_vertices` maps each contour vertex back to the source vertex index
/// so per-point corner radii stay aligned with the original network.
struct SplitContour {
    network: crate::scene::Network,
    source_vertices: Vec<usize>,
}

fn unused_path_reaches_start(
    start: usize,
    from: usize,
    skip_edge: usize,
    edges_uv: &[(usize, usize)],
    incident: &[Vec<usize>],
    used: &[bool],
    budget: usize,
) -> bool {
    let mut seen = std::collections::HashSet::new();
    let mut stack = vec![from];
    while let Some(vertex) = stack.pop() {
        if vertex == start {
            return true;
        }
        if !seen.insert(vertex) {
            continue;
        }
        if seen.len() > budget {
            return false;
        }
        for &edge_index in &incident[vertex] {
            if edge_index == skip_edge || used[edge_index] {
                continue;
            }
            let (u, v) = edges_uv[edge_index];
            let next = if vertex == u {
                v
            } else if vertex == v {
                u
            } else {
                continue;
            };
            if !seen.contains(&next) {
                stack.push(next);
            }
        }
    }
    false
}

/// Decompose a non-sequential network into independently editable Sketch
/// shapePath contours. Every edge is used once and every vertex must belong to
/// at least one contour; otherwise the caller keeps its documented fallback.
fn split_network_contours(net: &crate::scene::Network) -> Option<Vec<SplitContour>> {
    if net.vertices.is_empty() || net.edges.is_empty() {
        return None;
    }
    let mut vertex_index: std::collections::HashMap<&str, usize> =
        std::collections::HashMap::with_capacity(net.vertices.len());
    for (index, vertex) in net.vertices.iter().enumerate() {
        if vertex_index.insert(vertex.id.as_str(), index).is_some() {
            return None;
        }
    }
    let mut edges_uv = Vec::with_capacity(net.edges.len());
    let mut incident: Vec<Vec<usize>> = vec![Vec::new(); net.vertices.len()];
    for (index, edge) in net.edges.iter().enumerate() {
        let u = *vertex_index.get(edge.from.as_str())?;
        let v = *vertex_index.get(edge.to.as_str())?;
        edges_uv.push((u, v));
        incident[u].push(index);
        if v != u {
            incident[v].push(index);
        }
    }
    let mut used = vec![false; net.edges.len()];
    let mut covered = vec![false; net.vertices.len()];
    let mut contours = Vec::new();
    for start_edge in 0..net.edges.len() {
        if used[start_edge] {
            continue;
        }
        let start_vertex = edges_uv[start_edge].0;
        let mut steps: Vec<(usize, bool)> = Vec::new();
        let mut vertex_indices = vec![start_vertex];
        covered[start_vertex] = true;
        let mut current = start_vertex;
        let mut first = true;
        let mut closed = false;
        loop {
            let chosen = if first {
                first = false;
                Some((start_edge, false))
            } else {
                let candidates: Vec<(usize, bool)> = incident[current]
                    .iter()
                    .filter_map(|&edge_index| {
                        if used[edge_index] {
                            return None;
                        }
                        let (u, v) = edges_uv[edge_index];
                        if current == u {
                            Some((edge_index, false))
                        } else if current == v {
                            Some((edge_index, true))
                        } else {
                            None
                        }
                    })
                    .collect();
                if candidates.len() <= 1 {
                    candidates.first().copied()
                } else if let Some(&chosen) = candidates.iter().find(|(edge_index, reverse)| {
                    let (u, v) = edges_uv[*edge_index];
                    let next = if *reverse { u } else { v };
                    next == start_vertex
                }) {
                    Some(chosen)
                } else {
                    // At a branch prefer a continuation that can still return
                    // to the contour start, so a dangling branch cannot split
                    // an otherwise closed ring into open chains.
                    candidates
                        .iter()
                        .copied()
                        .find(|(edge_index, reverse)| {
                            let (u, v) = edges_uv[*edge_index];
                            let next = if *reverse { u } else { v };
                            unused_path_reaches_start(
                                start_vertex,
                                next,
                                *edge_index,
                                &edges_uv,
                                &incident,
                                &used,
                                4096,
                            )
                        })
                        .or_else(|| candidates.first().copied())
                }
            };
            let Some((edge_index, reverse)) = chosen else {
                break;
            };
            used[edge_index] = true;
            steps.push((edge_index, reverse));
            let (u, v) = edges_uv[edge_index];
            let next = if reverse { u } else { v };
            if next == start_vertex {
                closed = true;
                break;
            }
            vertex_indices.push(next);
            covered[next] = true;
            current = next;
        }
        if steps.is_empty() {
            return None;
        }
        let mut vertices = Vec::with_capacity(vertex_indices.len());
        let mut curve_modes = BTreeMap::new();
        for &index in &vertex_indices {
            let vertex = &net.vertices[index];
            vertices.push(vertex.clone());
            if let Some(mode) = net
                .curve_modes
                .as_ref()
                .and_then(|modes| modes.get(&vertex.id))
            {
                curve_modes.insert(vertex.id.clone(), *mode);
            }
        }
        let mut edges = Vec::with_capacity(steps.len());
        for (step_index, &(edge_index, reverse)) in steps.iter().enumerate() {
            let edge = &net.edges[edge_index];
            let from_index = vertex_indices[step_index];
            let to_index = if step_index + 1 < vertex_indices.len() {
                vertex_indices[step_index + 1]
            } else if closed {
                start_vertex
            } else {
                return None;
            };
            let (from, to, c1, c2) = if reverse {
                (&edge.to, &edge.from, edge.c2, edge.c1)
            } else {
                (&edge.from, &edge.to, edge.c1, edge.c2)
            };
            if *from != net.vertices[from_index].id || *to != net.vertices[to_index].id {
                return None;
            }
            edges.push(crate::scene::Edge {
                id: edge.id.clone(),
                from: from.clone(),
                to: to.clone(),
                c1,
                c2,
            });
        }
        let contour = crate::scene::Network {
            filled_faces: None,
            curve_modes: (!curve_modes.is_empty()).then(|| Box::new(curve_modes)),
            vertices,
            edges,
            fill_rule: net.fill_rule.clone(),
        };
        let ordered = if closed {
            sequential_contour(&contour, true)
        } else {
            sequential_contour(&contour, false)
        };
        if !ordered {
            return None;
        }
        contours.push(SplitContour {
            network: contour,
            source_vertices: vertex_indices,
        });
    }
    if used.iter().any(|value| !value) || covered.iter().any(|value| !value) {
        return None;
    }
    (contours.len() > 1).then_some(contours)
}

/// Official point-string grammar (`sketch-document` `point-string.schema.yaml`):
/// `^-?\d+(\.\d+)?(e-\d+)?$`. The published pattern leaves `.` unescaped; this
/// check uses a real decimal point, which that pattern also accepts.
pub(super) fn sketch_unit_schema(text: &str) -> bool {
    let rest = text.strip_prefix('-').unwrap_or(text);
    let (mantissa, exponent) = match rest.split_once('e') {
        Some((mantissa, exponent)) => {
            if !exponent.starts_with('-')
                || exponent.len() == 1
                || !exponent[1..].bytes().all(|b| b.is_ascii_digit())
            {
                return false;
            }
            (mantissa, true)
        }
        None => (rest, false),
    };
    let _ = exponent;
    let (whole, fraction) = match mantissa.split_once('.') {
        Some((whole, fraction)) => (whole, Some(fraction)),
        None => (mantissa, None),
    };
    !whole.is_empty()
        && whole.bytes().all(|b| b.is_ascii_digit())
        && fraction.is_none_or(|fraction| {
            !fraction.is_empty() && fraction.bytes().all(|b| b.is_ascii_digit())
        })
}

pub(super) fn same_f64_bits(text: &str, value: f64) -> bool {
    text.parse::<f64>()
        .ok()
        .is_some_and(|parsed| parsed.to_bits() == value.to_bits())
}

/// Expand `1.25e20` into a plain decimal. The schema allows only a negative
/// exponent, and the digit shift keeps the shortest round-trip.
pub(super) fn expand_nonnegative_exponent(debug: &str) -> Option<String> {
    let negative = debug.starts_with('-');
    let rest = debug.strip_prefix('-').unwrap_or(debug);
    let (mantissa, exponent) = rest.split_once(['e', 'E'])?;
    if exponent.starts_with('-') {
        return None;
    }
    let exponent: i32 = exponent.trim_start_matches('+').parse().ok()?;
    let (whole, fraction) = mantissa.split_once('.').unwrap_or((mantissa, ""));
    if whole.is_empty()
        || !whole.bytes().all(|b| b.is_ascii_digit())
        || !fraction.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let digits = format!("{whole}{fraction}");
    let point = whole.len() as i32 + exponent;
    let body = if point <= 0 {
        let zeros = "0".repeat((-point) as usize);
        let tail = digits.trim_end_matches('0');
        format!("0.{zeros}{tail}")
    } else if point as usize >= digits.len() {
        let zeros = "0".repeat(point as usize - digits.len());
        format!("{digits}{zeros}")
    } else {
        let index = point as usize;
        let tail = digits[index..].trim_end_matches('0');
        if tail.is_empty() {
            digits[..index].to_string()
        } else {
            format!("{}.{}", &digits[..index], tail)
        }
    };
    let body = body.trim_start_matches('0');
    let body = if body.is_empty() || body.starts_with('.') {
        format!("0{body}")
    } else {
        body.to_string()
    };
    Some(if negative { format!("-{body}") } else { body })
}

pub(super) fn sketch_unit(value: f64) -> Result<String> {
    if !value.is_finite() {
        return Err(Error::Unsupported(
            "Sketch curve points require finite frame-normalized coordinates".into(),
        ));
    }
    let display = format!("{value}");
    if sketch_unit_schema(&display) && same_f64_bits(&display, value) {
        return Ok(display);
    }
    let debug = format!("{value:?}");
    let text = expand_nonnegative_exponent(&debug).unwrap_or(debug);
    if sketch_unit_schema(&text) && same_f64_bits(&text, value) {
        return Ok(text);
    }
    Err(Error::Unsupported(format!(
        "Sketch curve coordinate {value:?} cannot be written as a point string without coarsening it"
    )))
}

pub(super) fn frame_unit(value: f64, extent: f64) -> Result<f64> {
    if !value.is_finite() || !extent.is_finite() || extent < 0. {
        return Err(Error::Unsupported(
            "Sketch curve points require a finite nonnegative frame".into(),
        ));
    }
    if extent == 0. {
        if value == 0. {
            // A collapsed axis has one representable coordinate. Keep the sign
            // of zero; every other value would leave the frame.
            return Ok(value);
        }
        return Err(Error::Unsupported(
            "Sketch curve points are frame-normalized, so a nonzero coordinate on a zero-size axis cannot be stored without moving the geometry".into(),
        ));
    }
    let unit = value / extent;
    if !unit.is_finite() {
        return Err(Error::Unsupported(
            "Sketch curve points require finite frame-normalized coordinates".into(),
        ));
    }
    Ok(unit)
}

pub(super) fn sketch_curve_coordinate(x: f64, y: f64, width: f64, height: f64) -> Result<String> {
    Ok(format!(
        "{{{}, {}}}",
        sketch_unit(frame_unit(x, width)?)?,
        sketch_unit(frame_unit(y, height)?)?
    ))
}

pub(super) fn shape_path_curve_points(
    net: &crate::scene::Network,
    width: f64,
    height: f64,
    closed: bool,
    corner_radii: &[f64],
    lossy: &mut Vec<String>,
) -> Result<Vec<Value>> {
    let count = net.vertices.len();
    let ring = sequential_contour(net, closed);
    if !ring && count > 0 {
        note_lossy(lossy, "network-topology-flattened-to-ring");
    }
    let mut points = Vec::with_capacity(count);
    for (i, vertex) in net.vertices.iter().enumerate() {
        let (outgoing, incoming) = if ring {
            (
                net.edges.get(i).and_then(|edge| edge.c1),
                if i > 0 {
                    net.edges[i - 1].c2
                } else if closed {
                    net.edges[count - 1].c2
                } else {
                    None
                },
            )
        } else {
            (None, None)
        };
        use crate::scene::CurveMode;
        let mode = match net
            .curve_modes
            .as_ref()
            .and_then(|modes| modes.get(&vertex.id))
        {
            Some(CurveMode::Straight) => 1,
            Some(CurveMode::Mirrored) => 2,
            Some(CurveMode::Asymmetric) => 3,
            Some(CurveMode::Independent) => 4,
            None => curve_mode_of(vertex, outgoing, incoming),
        };
        let anchor = sketch_curve_coordinate(vertex.x, vertex.y, width, height)?;
        let curve_from = match outgoing {
            Some(point) => sketch_curve_coordinate(point.x, point.y, width, height)?,
            None => anchor.clone(),
        };
        let curve_to = match incoming {
            Some(point) => sketch_curve_coordinate(point.x, point.y, width, height)?,
            None => anchor.clone(),
        };
        points.push(json!({
            "_class": "curvePoint",
            "curveMode": mode,
            "hasCurveFrom": outgoing.is_some(),
            "hasCurveTo": incoming.is_some(),
            "point": anchor,
            "curveFrom": curve_from,
            "curveTo": curve_to,
            "cornerRadius": corner_radii.get(i).copied().unwrap_or(0.),
        }));
    }
    Ok(points)
}

/// 22 号字典 §1 export side: derive curveMode from the handle geometry at
/// one vertex. c1 is the outgoing handle (curveFrom), c2 the incoming one
/// (curveTo). No handles → 1 (Straight); two handles collinear with the
/// vertex → 2 (Mirrored) when equally long, 3 (Asymmetric) otherwise; a
/// single handle or non-collinear pair → 4 (Disconnected).
pub(super) fn curve_mode_of(
    v: &crate::scene::Vertex,
    c1: Option<crate::math::Point>,
    c2: Option<crate::math::Point>,
) -> i64 {
    let (Some(a), Some(b)) = (c1, c2) else {
        return if c1.is_some() || c2.is_some() { 4 } else { 1 };
    };
    let (ox, oy) = (a.x - v.x, a.y - v.y);
    let (ix, iy) = (b.x - v.x, b.y - v.y);
    let out_len = ox.hypot(oy);
    let in_len = ix.hypot(iy);
    let cross = (ox * iy - oy * ix).abs();
    if ox * ix + oy * iy >= 0. || cross > 1e-9 * (1. + out_len * in_len) {
        return 4;
    }
    if (out_len - in_len).abs() <= 1e-9 * (1. + out_len.max(in_len)) {
        2
    } else {
        3
    }
}

/// Kernel paint objects stored inside instance overrides (fig imports keep
/// converted `fillPaints` there) become Sketch color override values.
pub(super) fn override_object_to_sketch(
    value: &Value,
    settings: ColorSettings,
) -> Result<Option<Value>> {
    if value.get("kind").and_then(Value::as_str) == Some("solid")
        && let Some(color) = value.get("color").and_then(Value::as_str)
    {
        let opacity = value.get("opacity").and_then(Value::as_f64).unwrap_or(1.);
        return Ok(Some(hex_to_rgba(color, opacity, settings)?));
    }
    Ok(None)
}

/// 22 号字典 §5 import side: an image override archives its value as an
/// MSJSONFileReference dict pointing into the bundle's `images/` blobs.
/// Resolve the blob into a self-contained data URI so the value survives in
/// the kernel model without the original container. `None` means the value
/// was an image reference whose blob could not be found — the caller keeps
/// the raw dict and reports the gap. Color (`color:fill-N`/`color:shadow-N`)
/// and layerStyle override dicts pass through untouched; the export side
/// writes native `_class` payloads back verbatim.
pub(super) fn sketch_override_value_from_native(
    files: &BTreeMap<String, Vec<u8>>,
    sources: &SourceBitmapRefs,
    field: &str,
    value: &Value,
) -> Option<Value> {
    let is_image_ref = value.get("_ref").and_then(Value::as_str).is_some()
        && (field.ends_with("_image")
            || value.get("_ref_class").and_then(Value::as_str) == Some("MSImageData"));
    if !is_image_ref {
        return Some(value.clone());
    }
    let reference = value.get("_ref").and_then(Value::as_str)?;
    if let Some((uri, _)) = sources
        .get(reference)
        .or_else(|| sources.get(&format!("images/{reference}")))
    {
        return Some(Value::String(uri.to_string()));
    }
    lookup_archive_image(files, reference)
        .and_then(|(_, bytes)| sketch_image_data_uri(bytes).ok())
        .map(Value::String)
}

/// 22 号字典 §5 export side: one object-typed override value → its native
/// Sketch payload. Native archived dicts (color overrides, image file
/// references, layerStyle style objects) carry `_class` and pass through
/// verbatim; kernel paint objects convert — solid fills through
/// [`override_object_to_sketch`], image fills archive their blob and
/// reference it. Anything else returns `None` and is reported by the caller.
pub(super) fn sketch_override_value_to_native(
    value: &Value,
    images: &mut ExportedImages,
) -> Result<Option<Value>> {
    if value.get("_class").is_some() {
        return Ok(Some(value.clone()));
    }
    if let converted @ Some(_) =
        override_object_to_sketch(value, images.color_settings.unwrap_or_default())?
    {
        return Ok(converted);
    }
    if value.get("kind").and_then(Value::as_str) == Some("image")
        && let Some(uri) = value.get("image").and_then(Value::as_str)
        && let Some((member, _)) = images.image_reference(uri)?
    {
        return Ok(Some(
            json!({"_class": "MSJSONFileReference", "_ref_class": "MSImageData", "_ref": member}),
        ));
    }
    Ok(None)
}

/// Sketch paragraph alignment (sketchformat/text.py): LEFT=0 RIGHT=1
/// CENTER=2 JUSTIFIED=3.
pub(super) fn paragraph_alignment(align: &str) -> i64 {
    match align {
        "end" => 1,
        "center" => 2,
        "justify" => 3,
        _ => 0,
    }
}

pub(super) fn alignment_from_code(code: i64) -> &'static str {
    match code {
        1 => "end",
        2 => "center",
        3 => "justify",
        _ => "start",
    }
}

/// Font weight → closest PostScript-ish font name suffix is not derivable;
/// runs keep the authored font name verbatim instead.
pub(super) fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

/// Sketch stores blend modes as enum integers (0 = Normal, …).
pub(super) fn class_for_kind(kind: &str) -> &'static str {
    match kind {
        "frame" => "artboard",
        "group" => "group",
        "rect" | "rectangle" => "rectangle",
        "ellipse" => "oval",
        "star" => "star",
        "polygon" => "polygon",
        "path" | "vector" => "shapePath",
        "text" => "text",
        "image" => "bitmap",
        "slice" => "slice",
        "hotspot" => "hotspot",
        _ => "group",
    }
}

pub(super) fn sketch_text_behaviour(node: &Node) -> i64 {
    use crate::layout::SizeMode;
    match node.sizing.as_ref() {
        Some(s) if s.width == SizeMode::Hug && s.height == SizeMode::Hug => 0,
        Some(s) if s.height == SizeMode::Hug => 1,
        None => node
            .bindings
            .get("sketchTextBehaviour")
            .and_then(|value| value.parse::<i64>().ok())
            .unwrap_or(2),
        _ => 2,
    }
}

pub(super) const SKETCH_STYLE_FONT_RECEIPT: &str = "sketchSourceStyleFontDescriptor";

#[derive(serde::Serialize, serde::Deserialize)]
pub(super) struct SketchTextSizingReceipt {
    pub(super) horizontal: bool,
    pub(super) vertical: bool,
    pub(super) model: crate::layout::Sizing,
}

#[derive(serde::Serialize, serde::Deserialize)]
pub(super) struct SketchStyleFontReceipt {
    pub(super) native: Value,
    pub(super) face: String,
    pub(super) size: f64,
    pub(super) weight: f32,
}

pub(super) fn is_plain_style_font_descriptor(value: &Value) -> bool {
    let Some(descriptor) = value.as_object() else {
        return false;
    };
    let Some(attributes) = value.get("attributes").and_then(Value::as_object) else {
        return false;
    };
    let feature_count = match attributes.get("featureSettings") {
        None => 0,
        Some(settings) if text_features::valid(settings) => 1,
        Some(_) => return false,
    };
    let valid_variation = match attributes.get("variation") {
        None => attributes.len() == 2 + feature_count,
        Some(Value::Object(axes)) => {
            attributes.len() == 3 + feature_count
                && axes.len() <= 16
                && axes.iter().all(|(tag, axis)| {
                    !tag.is_empty()
                        && tag.len() <= 32
                        && !tag.chars().any(char::is_control)
                        && axis.as_f64().is_some_and(f64::is_finite)
                })
        }
        Some(_) => false,
    };
    descriptor.len() == 2
        && value["_class"] == "fontDescriptor"
        && valid_variation
        && value["attributes"]["name"].as_str().is_some_and(|name| {
            !name.is_empty() && name.len() <= 128 && !name.chars().any(char::is_control)
        })
        && value["attributes"]["size"]
            .as_f64()
            .is_some_and(|size| size.is_finite() && size > 0.)
}

pub(super) fn native_style_font_descriptor(layer: &Value) -> Option<&Value> {
    layer
        .pointer("/style/textStyle/encodedAttributes/MSAttributedStringFontAttribute")
        .filter(|descriptor| is_plain_style_font_descriptor(descriptor))
}

pub(super) fn native_text_projection(layer: &Value) -> Value {
    let mut value = json!({"attributedString":layer.get("attributedString"),"verticalAlignment":layer.pointer("/style/textStyle/verticalAlignment"),"textBehaviour":layer.get("textBehaviour"),"lineSpacingBehaviour":layer.get("lineSpacingBehaviour")});
    if let Some(descriptor) = native_style_font_descriptor(layer) {
        value["styleFontDescriptor"] = descriptor.clone();
    }
    value
}
pub(crate) fn text_layout_signature(node: &Node) -> Value {
    json!({"text":node.text,"fontSize":node.font_size,"textStyle":node.text_style,
        "textRuns":node.text_runs,"sizing":node.sizing})
}

pub(super) fn restore_unedited_text_frame(node: &mut Node, source: Option<&Value>) -> bool {
    let Some(source) = source else { return false };
    if !text_layout_signature_matches(node, source) {
        return false;
    }
    let (Some(width), Some(height), Some(transform), Some(sizing)) = (
        source.get("width").and_then(Value::as_f64),
        source.get("height").and_then(Value::as_f64),
        source
            .get("transform")
            .and_then(|value| serde_json::from_value::<Transform>(value.clone()).ok()),
        node.sizing.as_ref(),
    ) else {
        return false;
    };
    if (sizing.width != crate::layout::SizeMode::Hug && node.width != width)
        || (sizing.height != crate::layout::SizeMode::Hug && node.height != height)
    {
        return false;
    }
    let mut expected = transform;
    if sizing.width == crate::layout::SizeMode::Hug {
        let shift = (width - node.width) * crate::layout::text_anchor_factor(node);
        if shift != 0. {
            expected.0[4] += expected.0[0] * shift;
            expected.0[5] += expected.0[1] * shift;
        }
    }
    // Exact equality is deliberate: moving/scaling text is an authored edit.
    // Do not discard it using a broad geometric tolerance.
    if node.transform != expected {
        return false;
    }
    node.width = width;
    node.height = height;
    node.transform = transform;
    true
}

pub(super) fn exportable_sketch_source_face<'a>(
    source: &crate::design_system::FontSource,
    name: Option<&'a str>,
) -> Option<&'a str> {
    name.filter(|name| !name.is_empty() && name.len() <= 128 && !source.resolved.contains(*name))
}

/// Sketch resolves `MSAttributedStringFontAttribute.attributes.name`
/// against installed font *names*. Kernel font ids are resource-table keys —
/// a scanner digest is unresolvable there. Resolve through the document's
/// font table (PostScript name first, family second); the embedded default
/// keeps the historical HelveticaNeue mapping because Sketch cannot resolve
/// the editor's bundled CJK font either way.
pub(super) fn sketch_font_name(doc: &Document, font_id: &str, source_name: Option<&str>) -> String {
    if font_id.is_empty() || font_id == "default" {
        if let Some(name) = source_name {
            return name.to_owned();
        }
        return "HelveticaNeue".into();
    }
    doc.fonts
        .get(font_id)
        .map(|resource| {
            resource
                .postscript
                .as_deref()
                .filter(|name| !name.is_empty())
                .map(str::to_owned)
                .or_else(|| {
                    use base64::Engine as _;
                    let data = resource
                        .data
                        .split_once(',')
                        .map(|(_, data)| data)
                        .unwrap_or(&resource.data);
                    let bytes = base64::engine::general_purpose::STANDARD
                        .decode(data)
                        .ok()?;
                    let face = ttf_parser::Face::parse(&bytes, resource.index).ok()?;
                    crate::font::face_name_value(&face, &[ttf_parser::name_id::POST_SCRIPT_NAME])
                })
                .unwrap_or_else(|| resource.family.clone())
        })
        .unwrap_or_else(|| font_id.to_owned())
}

// Sketch serializes CoreText axis identifiers as decimal OpenType tags.
pub(super) fn sketch_font_axes(
    value: Option<&Value>,
    notes: &mut Vec<String>,
) -> Option<Vec<crate::font::TextVariation>> {
    let native = value?.as_object()?;
    let mut axes = Vec::new();
    for (key, raw) in native {
        if key == "2003265652" {
            continue;
        } // wght uses the existing weight field.
        let tag = key
            .parse::<u32>()
            .ok()
            .filter(|v| v.to_string() == *key)
            .map(u32::to_be_bytes);
        if let Some(bytes) = tag.filter(|tag| tag.iter().all(u8::is_ascii_alphanumeric))
            && let Some(value) = raw.as_f64().filter(|n| n.abs() <= 10_000.)
            && axes.len() < 16
        {
            axes.push(crate::font::TextVariation {
                tag: String::from_utf8(bytes.to_vec()).expect("ASCII axis"),
                value,
            });
        } else if !notes.iter().any(|n| n == "unsupported-font-variation") {
            notes.push("unsupported-font-variation".into());
        }
    }
    (!axes.is_empty()).then_some(axes)
}

pub(super) fn sketch_font_descriptor(
    doc: &Document,
    axes: &mut BTreeMap<String, bool>,
    font_id: &str,
    size: f64,
    weight: f32,
    source_name: Option<&str>,
) -> Value {
    let mut descriptor = json!({"_class":"fontDescriptor", "attributes":{
        "name":sketch_font_name(doc, font_id, source_name), "size":size}});
    let has_weight = *axes.entry(font_id.into()).or_insert_with(|| {
        let Some(resource) = doc.fonts.get(font_id) else {
            return false;
        };
        use base64::Engine as _;
        let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(resource.data.as_bytes())
        else {
            return false;
        };
        let Ok(face) = ttf_parser::Face::parse(&bytes, resource.index) else {
            return false;
        };
        face.variation_axes()
            .into_iter()
            .any(|axis| axis.tag == ttf_parser::Tag::from_bytes(b"wght"))
    });
    if has_weight {
        descriptor["attributes"]["variation"] = json!({"2003265652":weight});
    }
    descriptor
}

pub(super) fn exported_symbol_id(doc: &Document, id: &str) -> String {
    let Some(master) = doc.nodes.get(id) else {
        return id.to_owned();
    };
    master
        .bindings
        .get("symbolID")
        .cloned()
        .or_else(|| {
            doc.design_system
                .as_ref()
                .and_then(|system| system.sketch_containers.get("nodeMetadata"))
                .and_then(|metadata| metadata.get(id))
                .and_then(|metadata| metadata.get("bindings"))
                .and_then(|bindings| bindings.get("symbolID"))
                .and_then(Value::as_str)
                .map(str::to_owned)
        })
        .unwrap_or_else(|| {
            if master.component.is_some() {
                sketch_id(id)
            } else {
                id.to_owned()
            }
        })
}

/// Sketch rebuilds installed masters from the library's original snapshot
/// on reopen. Use its real wire IDs for both the cached layers and override
/// paths. Local editor IDs stay in originalId and in the FD library map.
pub(super) fn exported_layer_id(doc: &Document, id: &str) -> String {
    sketch_id(
        doc.nodes
            .get(id)
            .and_then(|n| sketch_binding(doc, n, "sketchInstalledWireID"))
            .unwrap_or(id),
    )
}

pub(super) fn exported_override_path<'a>(
    doc: &'a Document,
    component: &str,
    path: &str,
    owner: Option<&'a Node>,
) -> Option<String> {
    let mut placements: Vec<_> = owner.into_iter().map(|node| (node, 0)).collect();
    let mut scope = component.to_owned();
    let mut native = Vec::new();
    let parts: Vec<_> = path.split('/').collect();
    for (index, part) in parts.iter().enumerate() {
        let mut pending = vec![scope.clone()];
        let mut visited = std::collections::BTreeSet::new();
        let mut found = None;
        while let Some(id) = pending.pop() {
            if !visited.insert(id.clone()) || visited.len() > 20000 {
                return None;
            }
            let node = doc.nodes.get(&id)?;
            if (index == 0 && *part == "$root" && id == scope)
                || node.component_key.as_deref().unwrap_or(&node.id) == *part
            {
                found = Some(node);
                break;
            }
            if id == scope || node.instance.is_none() {
                pending.extend(node.children.iter().cloned());
            }
        }
        let node = found?;
        native.push(exported_layer_id(doc, &node.id));
        if index + 1 < parts.len() {
            let instance = node.instance.as_ref()?;
            scope = effective_symbol_swap(&placements, &parts, index, None)
                .unwrap_or(&instance.component_id)
                .to_owned();
            placements.push((node, index + 1));
        }
    }
    Some(native.join("/"))
}

/// Resolve an authored override path to its master template layer. Used to
/// preserve unmentioned style parts when Sketch replaces a whole layer style.
fn override_target_node<'a>(
    doc: &'a Document,
    component: &str,
    path: &str,
    owner: Option<&'a Node>,
) -> Option<&'a Node> {
    let mut placements: Vec<_> = owner.into_iter().map(|node| (node, 0usize)).collect();
    let mut scope = component.to_owned();
    let parts: Vec<_> = path.split('/').collect();
    for (index, part) in parts.iter().enumerate() {
        let mut pending = vec![scope.clone()];
        let mut visited = BTreeSet::new();
        let mut found = None;
        while let Some(id) = pending.pop() {
            if !visited.insert(id.clone()) || visited.len() > 20000 {
                return None;
            }
            let node = doc.nodes.get(&id)?;
            if (index == 0 && *part == "$root" && id == scope)
                || node.component_key.as_deref().unwrap_or(&node.id) == *part
            {
                found = Some(node);
                break;
            }
            if id == scope || node.instance.is_none() {
                pending.extend(node.children.iter().cloned());
            }
        }
        let node = found?;
        if index + 1 == parts.len() {
            return Some(node);
        }
        let instance = node.instance.as_ref()?;
        let swapped = placements.iter().find_map(|(placement, start)| {
            let sub = parts[*start..=index].join("/");
            placement
                .instance
                .as_ref()?
                .overrides
                .get(&sub)?
                .get("swapComponent")?
                .as_str()
        });
        scope = swapped.unwrap_or(&instance.component_id).to_owned();
        placements.push((node, index + 1));
    }
    None
}

/// Sketch's frame/rotation/flips represent rigid local placement. Test only
/// floating-point orthogonality here; never flatten scale/shear to identity.
pub(super) fn sketch_placement(node: &Node) -> Option<([f64; 4], f64, [bool; 2])> {
    crate::sketch::geometry::frame_placement(node.transform, node.width, node.height)
}

pub(super) fn required_sketch_placement(node: &Node) -> Result<([f64; 4], f64, [bool; 2])> {
    sketch_placement(node).ok_or_else(|| Error::Unsupported(format!(
        "Sketch export cannot represent scaled or sheared affine placement on layer `{}` without changing editable geometry; use the native document format",
        node.id
    )))
}

fn sketch_parent_transform(doc: &Document, id: &str) -> Transform {
    let parents = crate::render_index::Parents::new(doc);
    let chain: Vec<_> = parents.ancestors(id).collect();
    let mut matrix = Transform::default();
    for ancestor in chain.into_iter().rev() {
        if let Some(node) = doc.nodes.get(ancestor) {
            matrix = matrix.concat(node.transform);
        }
    }
    matrix
}

pub(super) fn export_layer(doc: &Document, id: &str, images: &mut ExportedImages) -> Result<Value> {
    let parent = sketch_parent_transform(doc, id);
    export_layer_with_parent(doc, id, parent, images, true)
}

pub(super) fn export_layer_with_parent(
    doc: &Document,
    id: &str,
    parent: Transform,
    images: &mut ExportedImages,
    descendants: bool,
) -> Result<Value> {
    export_layer_impl(doc, id, parent, images, descendants)
}

fn export_layer_impl(
    doc: &Document,
    id: &str,
    parent: Transform,
    images: &mut ExportedImages,
    descendants: bool,
) -> Result<Value> {
    let mut node = doc.nodes.get(id).cloned();
    if let Some(n) = &mut node
        && let Some(geometry) = n.vector_geometry.take()
    {
        let limit = crate::vector_geometry::MAX_COMMANDS;
        let network = match geometry
            .shared_network(limit)
            .map_err(Error::InvalidDocument)?
        {
            Some(network) => network,
            None => {
                let fig_source = doc
                    .design_system
                    .as_ref()
                    .and_then(|system| system.sketch_containers.get("figDocument"))
                    .and_then(|source| source.get("source"))
                    .and_then(Value::as_str)
                    == Some("figma");
                if !fig_source {
                    return Err(Error::Unsupported(format!(
                        "Sketch cannot preserve independent fill and stroke paths on layer `{}`; retain the FD document or explicitly bake the geometry",
                        n.id
                    )));
                }
                // Outline masks are defined by fill geometry. Sketch ignores
                // their paint while using the layer as a clipping path.
                let outline = n.mask && matches!(n.mask_type.as_deref(), Some("shape" | "outline"));
                let painted_fill = n
                    .fills
                    .iter()
                    .any(|paint| paint.visible && paint.opacity > 0.);
                let painted_stroke = n.strokes.iter().any(|stroke| {
                    stroke.visible
                        && stroke.width > 0.
                        && stroke.paint.visible
                        && stroke.paint.opacity > 0.
                });
                // Non-centered strokes also depend on the fill silhouette
                // when that silhouette has no visible paint.
                let aligned_stroke = n.strokes.iter().any(|stroke| stroke.align != "center");
                if !outline && painted_stroke && (painted_fill || aligned_stroke) {
                    if !descendants {
                        return Err(Error::Unsupported(
                            "Independent FIG paths require a complete Sketch layer export".into(),
                        ));
                    }
                    return export_independent_fig_paths(doc, n, &geometry, parent, images);
                }
                let stroke = !outline && (painted_stroke || geometry.fill.is_empty());
                geometry
                    .sketch_contour_network(stroke, limit)
                    .map_err(Error::InvalidDocument)?
            }
        };
        n.network = Some(network.into());
    }
    export_prepared_layer(doc, id, node, parent, images, descendants)
}

/// A native shapePath has one path for both its fills and borders. Layer
/// opacity, transforms and masks belong to the enclosing group so they are
/// applied only once to the two independently editable paths.
pub(super) fn export_independent_fig_paths(
    doc: &Document,
    source: &Node,
    geometry: &crate::vector_geometry::VectorGeometry,
    parent: Transform,
    images: &mut ExportedImages,
) -> Result<Value> {
    if source.kind != "vector"
        || !source.children.is_empty()
        || source.boolean_operation.is_some()
        || source.instance.is_some()
        || source.dynamic_stroke.is_some()
        || source.path_offset != 0.
        || !source.style_refs.is_empty()
        || !source.effects.is_empty()
        || source.clip
    {
        return Err(Error::Unsupported(format!(
            "Sketch cannot preserve independent fill and stroke paths on layer `{}` with these layer properties; retain the FD document or explicitly bake the geometry",
            source.id
        )));
    }
    let mut group = source.clone();
    group.kind = "group".into();
    group.network = None;
    group.fills.clear();
    group.strokes.clear();
    group.radii = [0.; 4];
    group.smoothing = 0.;
    let source_world = parent.concat(source.transform);
    let mut wrapper = export_prepared_layer(doc, &source.id, Some(group), parent, images, false)?;
    let new_part = |role: &str, kind: &str| -> Result<Node> {
        let id = sketch_id(&format!("{}/fig-independent-{role}", source.id));
        if doc.nodes.contains_key(&id) {
            return Err(Error::Unsupported(
                "Sketch contour layer identifier already exists".into(),
            ));
        }
        let mut part = crate::facet::sample_node(&id, kind);
        part.name = format!("{} {role}", source.name);
        part.width = source.width;
        part.height = source.height;
        Ok(part)
    };
    let contour = |stroke: bool| {
        let role = if stroke { "Stroke" } else { "Fill" };
        let mut part = new_part(role, "vector")?;
        let network = geometry
            .sketch_contour_network(stroke, crate::vector_geometry::MAX_COMMANDS)
            .map_err(Error::InvalidDocument)?;
        if !sequential_contour(&network, false)
            && !sequential_contour(&network, true)
            && split_network_contours(&network).is_none()
        {
            return Err(Error::Unsupported(format!(
                "Sketch cannot preserve a compound independent {role} path on layer `{}`; retain the FD document or explicitly bake the geometry",
                source.id
            )));
        }
        part.network = Some(network.into());
        Ok(part)
    };
    let mut fill = contour(false)?;
    fill.fills = source.fills.clone();
    let mut stroke = contour(true)?;
    stroke.strokes = source.strokes.clone();
    let inside = stroke.strokes.iter().all(|s| s.align == "inside");
    let can_double_width = stroke
        .strokes
        .iter()
        .all(|s| s.width_profile.is_empty() && s.start_marker.is_none() && s.end_marker.is_none());
    if inside && !can_double_width || !inside && stroke.strokes.iter().any(|s| s.align != "center")
    {
        return Err(Error::Unsupported(format!(
            "Sketch cannot preserve independently aligned strokes on layer `{}`; retain the FD document or explicitly bake the geometry",
            source.id
        )));
    }
    let mut emit = |part: Node| {
        let id = part.id.clone();
        export_prepared_layer(doc, &id, Some(part), source_world, images, false)
    };
    let stroke_layer = if inside {
        // Figma clips inside borders against the fill outline even when the
        // stroke centerline follows a different path. An opaque fill mask
        // clips the doubled centered border to the same geometry in Sketch.
        let mut mask = new_part("Stroke mask", "vector")?;
        mask.network = fill.network.clone();
        mask.mask = true;
        mask.mask_type = Some("alpha".into());
        mask.fills.push(blank_paint("solid"));
        for border in &mut stroke.strokes {
            border.align = "center".into();
            border.width *= 2.;
        }
        let mut clipped = emit(new_part("Clipped stroke", "group")?)?;
        clipped["layers"] = Value::Array(vec![emit(mask)?, emit(stroke)?]);
        clipped
    } else {
        emit(stroke)?
    };
    wrapper["layers"] = Value::Array(vec![emit(fill)?, stroke_layer]);
    Ok(wrapper)
}

pub(super) fn export_prepared_layer(
    doc: &Document,
    id: &str,
    node: Option<Node>,
    parent: Transform,
    images: &mut ExportedImages,
    descendants: bool,
) -> Result<Value> {
    let mut source_text_frame_restored = false;
    let mut preserved_source_faces = Map::new();
    let restored_node = node
        .map(|mut node| -> Result<Node> {
            if node.kind == "line" && node.network.is_none() && node.vector_geometry.is_none() {
                node.kind="vector".into();
                node.bindings.insert("sketchOpenPath".into(),"true".into());
                node.network=Some(serde_json::from_value(json!({"vertices":[{"id":"a","x":0.,"y":0.},{"id":"b","x":node.width,"y":node.height}],"edges":[{"id":"ab","from":"a","to":"b"}],"fillRule":"nonzero"})).unwrap());
            }
            let metadata = doc
                .design_system
                .as_ref()
                .and_then(|system| system.sketch_containers.get("nodeMetadata"))
                .and_then(|metadata| metadata.get(id));
            if let Some(metadata) = metadata {
                if let Some(bindings) = metadata.get("bindings").and_then(|v| {
                    serde_json::from_value::<BTreeMap<String, String>>(v.clone()).ok()
                }) {
                    for (k, v) in bindings {
                        node.bindings.entry(k).or_insert(v);
                    }
                }
                if let Some(style_refs) = metadata.get("styleRefs").and_then(|v| {
                    serde_json::from_value::<BTreeMap<String, String>>(v.clone()).ok()
                }) {
                    let known_styles = doc.design_system.as_ref().map(|s| &s.styles);
                    for (k, v) in style_refs {
                        // Never resurrect a Sketch shared style that was imported into
                        // design_system.styles and later detached by the user.
                        if k == "sketchSharedStyleID"
                            && known_styles.is_some_and(|styles| styles.contains_key(&v))
                            && !node.style_refs.contains_key("fills")
                            && !node.style_refs.contains_key("textStyle")
                        {
                            continue;
                        }
                        node.style_refs.entry(k).or_insert(v);
                    }
                }
            }
            let source_text_layout = doc
                .design_system
                .as_ref()
                .and_then(|system| system.sketch_containers.get("textSourceLayouts"))
                .and_then(|layouts| layouts.get(id));
            source_text_frame_restored = restore_unedited_text_frame(&mut node, source_text_layout);
            if let Some(extent) = node
                .bindings
                .get("sketchSourceZeroExtent")
                .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
            {
                if node.width == 1e-6 && extent.get("width").and_then(Value::as_f64) == Some(0.) {
                    node.width = 0.;
                }
                if node.height == 1e-6 && extent.get("height").and_then(Value::as_f64) == Some(0.) {
                    node.height = 0.;
                }
            }
            Ok(node)
        })
        .transpose()?;
    let node = restored_node.as_ref();
    let world = parent.concat(node.map_or_else(Transform::default, |n| n.transform));
    let mut layer = Map::new();
    // Class refinement beyond pure kind (21 号 P1-5/P1-9): component frames
    // are symbol masters (as are native-imported masters, which carry their
    // symbolID in bindings but no kernel component payload), instances are
    // symbol instances, boolean groups are shape groups — all native Sketch
    // classes with their own JSON payloads.
    let mut class = node
        .map(|n| class_for_kind(n.kind.as_str()))
        .unwrap_or("group");
    let mut lossy: Vec<String> = Vec::new();
    // A native shapePath has one contour. A branched or multi-contour network
    // becomes a shapeGroup of contour shapePaths instead of flattening handles
    // and closing spurious diagonals across separate contours.
    let mut contour_split: Option<Vec<SplitContour>> = None;
    // Kernel interactions that exceed Sketch's one-flow-per-layer model and
    // must ride userInfo (written near the end of the node branch).
    let mut pending_user_prototype: Option<Value> = None;
    if let Some(n) = node {
        if n.graphic || n.component_set {
            class = "group";
        }
        // Admission represents native bitmaps as ordinary image-filled
        // rectangles. Restore that native class while the geometry/paint can
        // still express it, otherwise Sketch ignores bitmap color controls.
        if n.bindings.contains_key("sketchSourceBitmap")
            && matches!(n.kind.as_str(), "rectangle" | "image")
            && n.children.is_empty()
            && n.radii.iter().all(|r| *r == 0.)
            && let Some(p) = n.fills.first()
        {
            let extent = p.image.as_deref().and_then(|uri| images.image_extent(uri));
            let same_aspect = extent.is_some_and(|size| {
                (n.width * size[1] - n.height * size[0]).abs()
                    <= 1e-10 * n.width.max(n.height) * size[0].max(size[1])
            });
            let crop_ok = p
                .transform
                .and_then(sketch_bitmap_clipping_mask_from_transform)
                .is_some();
            if p.kind == "image"
                && p.visible
                && p.opacity == 1.
                && p.blend == "normal"
                && p.tile.is_none()
                && p.adjust.is_none()
                && ((p.transform.is_none() && (p.fit == "stretch" || same_aspect)) || crop_ok)
            {
                class = "bitmap";
            }
        }
        if n.bindings.contains_key("sketchSourceHotspot")
            && n.kind == "rectangle"
            && n.fills.is_empty()
            && n.strokes.is_empty()
            && n.effects.is_empty()
            && n.children.is_empty()
        {
            class = "hotspot";
        }
        if n.instance.is_some() {
            class = "symbolInstance";
        } else if n.component.is_some() || n.kind == "frame" && n.bindings.contains_key("symbolID")
        {
            class = "symbolMaster";
        } else if matches!(n.kind.as_str(), "group" | "vector") && n.boolean_operation.is_some() {
            class = "shapeGroup";
        } else if n.kind == "vector"
            && n.children.is_empty()
            && n.network.is_none()
            && n.vector_geometry.is_none()
            && n.bindings.contains_key("sketchSourceShapeGroup")
        {
            class = "shapeGroup";
        }
        if class == "shapePath"
            && n.children.is_empty()
            && let Some(network) = n.network.as_ref()
            && !sequential_contour(network, false)
            && !sequential_contour(network, true)
            && let Some(contours) = split_network_contours(network)
        {
            contour_split = Some(contours);
            class = "shapeGroup";
        }
    }
    layer.insert(
        "_class".into(),
        json!(if class == "hotspot" {
            "MSImmutableHotspotLayer"
        } else {
            class
        }),
    );
    layer.insert("do_objectID".into(), json!(exported_layer_id(doc, id)));
    // Canonical base field set every real Sketch layer carries (the
    // unarchiver constructs these via initWithUnarchiver: even when default).
    if let Some(description) = node.and_then(|n| sketch_binding(doc, n, "sketchUserDescription")) {
        layer.insert("userDescription".into(), json!(description));
    }
    layer.insert("booleanOperation".into(), json!(-1));
    layer.insert("clippingMaskMode".into(), json!(0));
    // Authored export formats return with their source-only fields by index;
    // layers without settings keep the canonical empty container.
    let export_formats: Vec<Value> = node
        .into_iter()
        .flat_map(|n| {
            n.export_settings
                .iter()
                .enumerate()
                .map(move |(index, setting)| (n, index, setting))
        })
        .map(|(node, index, setting)| {
            let mut value = json!({"_class":"exportFormat","absoluteSize":0,
                "relativeAvailabilityMethod":0,"visible":true});
            if let Some(entries) = sketch_binding(doc, node, "sketchExportFormatFields")
                .and_then(|raw| serde_json::from_str::<Vec<Value>>(raw).ok())
            {
                for fields in entries
                    .iter()
                    .filter(|entry| entry["index"] == index)
                    .filter_map(|entry| entry["fields"].as_object())
                {
                    for (key, source) in fields {
                        value[key] = source.clone();
                    }
                }
            }
            let sketch_format = match setting.format.to_ascii_lowercase().as_str() {
                "jpeg" => "jpg".to_string(),
                "pdf-vector" => "pdf".to_string(),
                other => other.to_string(),
            };
            value["fileFormat"] = json!(sketch_format);
            value["scale"] = json!(setting.scale);
            value["name"] = json!(setting.suffix);
            value
        })
        .collect();
    let layer_options =
        if node.and_then(|n| sketch_binding(doc, n, "exportGroupContentsOnly")) == Some("true") {
            1
        } else {
            node.and_then(|n| sketch_binding(doc, n, "sketchExportLayerOptions"))
                .and_then(|v| v.parse::<u64>().ok())
                .filter(|&v| v <= 2)
                .unwrap_or(0)
        };
    let included_layer_ids: Vec<String> = node
        .and_then(|n| sketch_binding(doc, n, "sketchExportIncludedLayerIds"))
        .and_then(|raw| serde_json::from_str::<Vec<String>>(raw).ok())
        .unwrap_or_default();
    layer.insert(
        "exportOptions".into(),
        json!({
            "_class": "exportOptions", "includedLayerIds": included_layer_ids, "layerOptions": layer_options,
            "shouldTrim": node.is_some_and(|n| sketch_binding(doc, n, SKETCH_TRIM_EXPORT) == Some("true")),
            "exportFormats": export_formats
        }),
    );
    layer.insert("hasClippingMask".into(), json!(false));
    layer.insert("hasCustomPrototypeVisibility".into(), json!(false));
    layer.insert("hasExplicitConstraints".into(), json!(false));
    layer.insert("isFixedToViewport".into(), json!(false));
    layer.insert("isFlippedHorizontal".into(), json!(false));
    layer.insert("isFlippedVertical".into(), json!(false));
    layer.insert(
        "isTemplate".into(),
        json!(node.is_some_and(|n| n.sketch_template)),
    );
    layer.insert("layerListExpandedType".into(), json!(0));
    layer.insert("nameIsFixed".into(), json!(false));
    layer.insert("resizingConstraint".into(), json!(63));
    layer.insert("resizingType".into(), json!(0));
    layer.insert(
        "shouldBreakMaskChain".into(),
        json!(node.is_some_and(|n| n.mask_chain == Some(crate::scene::MaskChain::Break))),
    );
    layer.insert("prototypeScrolling".into(), json!(0));
    layer.insert("prototypeVisibility".into(), json!(0));
    layer.insert("prototypeVisibilityTrigger".into(), json!(0));
    layer.insert("horizontalSizing".into(), json!(0));
    layer.insert("verticalSizing".into(), json!(0));
    layer.insert("horizontalPins".into(), json!(0));
    layer.insert("verticalPins".into(), json!(0));
    if let Some(n) = node {
        let responsive_sketch_instance = sketch_responsive_instance(doc, n);
        layer.insert("name".into(), json!(n.name));
        layer.insert("isVisible".into(), json!(n.visible));
        layer.insert("isLocked".into(), json!(n.locked));
        if n.fixed_to_viewport == Some(true) {
            layer.insert("isFixedToViewport".into(), json!(true));
        }
        let (frame, rotation, flip) = required_sketch_placement(n)?;
        layer.insert("frame".into(), json!({"_class":"rect", "x":frame[0], "y":frame[1], "width":frame[2], "height":frame[3]}));
        layer.insert("rotation".into(), json!(rotation));
        layer.insert("isFlippedHorizontal".into(), json!(flip[0]));
        layer.insert("isFlippedVertical".into(), json!(flip[1]));
        let t = n.transform.0;
        if let Some(source) = n
            .bindings
            .get("sketchSourceTransform")
            .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
            && let Some(source_matrix) = source
                .get("matrix")
                .and_then(|v| serde_json::from_value::<[f64; 6]>(v.clone()).ok())
            && let Some(source_frame) = source
                .get("frame")
                .and_then(|v| serde_json::from_value::<[f64; 4]>(v.clone()).ok())
            && let Some(rotation) = source["rotation"].as_f64()
            && let Ok(flip) = serde_json::from_value::<[bool; 2]>(source["flip"].clone())
            // FDs saved with the old flip order keep their authored matrix.
            && layer_transform(source_frame, rotation, flip)
                .0
                .into_iter()
                .zip(source_matrix)
                .all(|(a, b)| (a - b).abs() <= 1e-9)
        {
            if source_matrix == t && source_frame[2] == n.width && source_frame[3] == n.height {
                layer.insert("frame".into(), json!({"_class":"rect", "x":source_frame[0], "y":source_frame[1], "width":source_frame[2], "height":source_frame[3]}));
                layer.insert("rotation".into(), source["rotation"].clone());
                layer.insert("isFlippedHorizontal".into(), source["flip"][0].clone());
                layer.insert("isFlippedVertical".into(), source["flip"][1].clone());
            } else if source_matrix[..4]
                .iter()
                .zip(&t[..4])
                .all(|(a, b)| (a - b).abs() <= 1e-6)
            {
                let placed = [
                    t[4] - n.width / 2. + t[0] * n.width / 2. + t[2] * n.height / 2.,
                    t[5] - n.height / 2. + t[1] * n.width / 2. + t[3] * n.height / 2.,
                    n.width,
                    n.height,
                ];
                if layer_transform(placed, rotation, flip)
                    .0
                    .into_iter()
                    .zip(t)
                    .all(|(a, b)| (a - b).abs() <= 1e-6)
                {
                    layer.insert("frame".into(), json!({"_class":"rect", "x":placed[0], "y":placed[1], "width":placed[2], "height":placed[3]}));
                    layer.insert("rotation".into(), source["rotation"].clone());
                    layer.insert("isFlippedHorizontal".into(), source["flip"][0].clone());
                    layer.insert("isFlippedVertical".into(), source["flip"][1].clone());
                }
            }
        }
        if source_text_frame_restored
            && let Some(frame) = doc
                .design_system
                .as_ref()
                .and_then(|system| system.sketch_containers.get("textSourceLayouts"))
                .and_then(|layouts| layouts.get(id))
                .and_then(|source| source.get("frame"))
        {
            layer.insert("frame".into(), frame.clone());
        }
        if let Some(frame) = layer.get_mut("frame").and_then(Value::as_object_mut)
            && (n.constrain_proportions || frame.contains_key("constrainProportions"))
        {
            frame.insert(
                "constrainProportions".into(),
                json!(n.constrain_proportions),
            );
        }
        let modern_layout = n
            .bindings
            .get("sketchModernLayout")
            .and_then(|raw| serde_json::from_str::<Map<String, Value>>(raw).ok());
        let modeled: Vec<String> = n
            .bindings
            .get("sketchModernLayoutModeled")
            .and_then(|raw| serde_json::from_str(raw).ok())
            .unwrap_or_default();
        let has_modern_field = |field: &str| {
            modern_layout.as_ref().is_some_and(|fields| {
                fields
                    .keys()
                    .any(|spelling| spelling.trim_start_matches('_') == field)
            })
        };
        let pin_code = |anchor| match anchor {
            crate::layout::Anchor::Start => 1,
            crate::layout::Anchor::End => 4,
            crate::layout::Anchor::Stretch => 5,
            _ => 0,
        };
        // P1-7: constraints → resizingConstraint bits (63 = Sketch's
        // measured default "free" value and must not re-import as a rule).
        if let Some(c) = &n.constraints
            && !(n
                .bindings
                .get("sketchGraphicReferenceOnly")
                .is_some_and(|flag| flag == "true")
                && c.horizontal == crate::layout::Anchor::Start
                && c.vertical == crate::layout::Anchor::Start)
        {
            let [fixed_x, fixed_y] = sketch_fixed_unpinned_axes(doc, n, n);
            let receipt = LegacyConstraintReceipt::from_node(doc, n);
            let [legacy_x, legacy_y] = receipt.as_ref().map_or([None; 2], |source| {
                // A modeled modern pin can override the imported legacy
                // anchor. Compare edits to the pin that the layer loaded.
                let modern_pins = ["horizontalPins", "verticalPins"].map(|field| {
                    let fields = modern_layout.as_ref()?;
                    modeled.iter().find_map(|spelling| {
                        if spelling.trim_start_matches('_') != field {
                            return None;
                        }
                        sketch_pin_anchor(fields.get(spelling)?.as_u64()?)
                    })
                });
                source.retained_axes(c, modern_pins)
            });
            let x = if fixed_x {
                5
            } else {
                legacy_x.unwrap_or_else(|| constraint_axis_bits(c.horizontal, &mut lossy))
            };
            let y = if fixed_y {
                5
            } else {
                legacy_y.unwrap_or_else(|| constraint_axis_bits(c.vertical, &mut lossy))
            };
            let mask = receipt
                .as_ref()
                .filter(|_| !fixed_x && !fixed_y && legacy_x.is_some() && legacy_y.is_some())
                .map_or(x | (y << 3), |source| source.mask);
            layer.insert("resizingConstraint".into(), json!(mask));
            layer.insert("hasExplicitConstraints".into(), json!(true));
            for (field, anchor, legacy_axis) in [
                ("horizontalPins", c.horizontal, legacy_x),
                ("verticalPins", c.vertical, legacy_y),
            ] {
                // An unchanged imported legacy anchor keeps its original
                // representation even when layout updated its reference size.
                if !has_modern_field(field) && legacy_axis.is_none() {
                    layer.insert(field.into(), json!(pin_code(anchor)));
                }
            }
        }
        let sizing_code = |mode| match mode {
            crate::layout::SizeMode::Fixed => 0,
            crate::layout::SizeMode::Hug => 1,
            crate::layout::SizeMode::Fill => 2,
            crate::layout::SizeMode::Relative => 3,
        };
        if let Some(sizing) = &n.sizing {
            if sizing.width_ratio.is_some() || !has_modern_field("horizontalSizing") {
                layer.insert("horizontalSizing".into(), json!(sizing_code(sizing.width)));
            }
            if sizing.height_ratio.is_some() || !has_modern_field("verticalSizing") {
                layer.insert("verticalSizing".into(), json!(sizing_code(sizing.height)));
            }
            if sizing.has_relative_sizing() {
                layer.insert(
                    "percentageSize".into(),
                    json!(format!(
                        "{{{}, {}}}",
                        sizing.width_ratio.unwrap_or(0.),
                        sizing.height_ratio.unwrap_or(0.)
                    )),
                );
            }
        }
        // Per-item flex overrides carry both absolute placement and the
        // authored cross-axis alignment. A center/end item previously lost its
        // alignSelf because only absolute placement synthesized the record.
        let sizing = n.sizing_value();
        let has_sizing_limits = sizing.min_width > 0.01
            || sizing.min_height > 0.01
            || sizing.max_width < 1e7
            || sizing.max_height < 1e7;
        if (sizing.absolute || sizing.align_self.is_some() || has_sizing_limits)
            && !has_modern_field("flexItem")
        {
            let align_code = match sizing.align_self {
                Some(crate::layout::Align::Start) => 0,
                Some(crate::layout::Align::Center) | Some(crate::layout::Align::UnsafeCenter) => 1,
                Some(crate::layout::Align::End) | Some(crate::layout::Align::UnsafeEnd) => 2,
                Some(crate::layout::Align::Stretch) => 3,
                Some(crate::layout::Align::Baseline) => 4,
                _ => 5,
            };
            layer.insert(
                "flexItem".into(),
                json!({"_class":"MSImmutableFlexItem","alignSelf":align_code,
                "ignoreLayout":sizing.absolute,"preserveSpaceWhenHidden":false}),
            );
        }
        // Sketch 2026.3+ stack items expose optional per-axis min/max bounds at
        // the layer level as NSSize strings "{w, h}" (0 = unconstrained) (#4615).
        if (sizing.min_width > 0.01 || sizing.min_height > 0.01) && !has_modern_field("minSize") {
            let w = if sizing.min_width > 0.01 {
                sizing.min_width
            } else {
                0.
            };
            let h = if sizing.min_height > 0.01 {
                sizing.min_height
            } else {
                0.
            };
            layer.insert("minSize".into(), json!(format!("{{{w}, {h}}}")));
        }
        if (sizing.max_width < 1e7 || sizing.max_height < 1e7) && !has_modern_field("maxSize") {
            let w = if sizing.max_width < 1e7 {
                sizing.max_width
            } else {
                0.
            };
            let h = if sizing.max_height < 1e7 {
                sizing.max_height
            } else {
                0.
            };
            layer.insert("maxSize".into(), json!(format!("{{{w}, {h}}}")));
        }
        // Sketch 2025 modern layout fields return verbatim under their
        // original archived spelling (plain/`_`/`__`), overriding the
        // default zeros written above.
        if let Some(fields) = &modern_layout {
            for (spelling, value) in fields {
                let mut value = value.clone();
                let key = spelling.trim_start_matches('_');
                let vertical = key.starts_with("vertical");
                let sizing = n.sizing_value();
                let current = if vertical {
                    sizing.height
                } else {
                    sizing.width
                };
                // An unmodeled Fit on a freeform container is dormant. A subsequent
                // explicit Relative/Fill edit still owns the axis when exporting.
                let changed_dormant_fit = matches!(n.kind.as_str(), "frame" | "group")
                    && key.ends_with("Sizing")
                    && value.as_u64() == Some(1)
                    && current != crate::layout::SizeMode::Fixed;
                if key == "flexItem" && value.is_object() {
                    value["ignoreLayout"] = json!(sizing.absolute);
                    let align_code = match sizing.align_self {
                        Some(crate::layout::Align::Start) => 0,
                        Some(crate::layout::Align::Center)
                        | Some(crate::layout::Align::UnsafeCenter) => 1,
                        Some(crate::layout::Align::End) | Some(crate::layout::Align::UnsafeEnd) => {
                            2
                        }
                        Some(crate::layout::Align::Stretch) => 3,
                        Some(crate::layout::Align::Baseline) => 4,
                        _ => 5,
                    };
                    value["alignSelf"] = json!(align_code);
                }
                if modeled.contains(spelling) || changed_dormant_fit {
                    if key.ends_with("Sizing") {
                        value = json!(sizing_code(current));
                    } else if key.ends_with("Pins") {
                        value = json!(n.constraints.as_ref().map_or(0, |constraints| {
                            pin_code(if vertical {
                                constraints.vertical
                            } else {
                                constraints.horizontal
                            })
                        }));
                    }
                }
                layer.insert(spelling.clone(), value);
            }
        }
        if let Some(source) = n
            .bindings
            .get("sketchSourceTextSizingRaw")
            .and_then(|raw| serde_json::from_str::<SketchTextSizingReceipt>(raw).ok())
            .filter(|source| n.sizing.as_ref() == Some(&source.model))
        {
            if !source.horizontal {
                layer.remove("horizontalSizing");
            }
            if !source.vertical {
                layer.remove("verticalSizing");
            }
        }
        // P1-9: boolean groups carry their operation on shapeGroup.
        if let Some(op) = &n.boolean_operation {
            layer.insert("booleanOperation".into(), json!(boolean_code(*op)));
        } else if let Some(op) = n
            .bindings
            .get("sketchOperandBooleanOperation")
            .and_then(|raw| serde_json::from_str::<crate::boolean::Operation>(raw).ok())
        {
            layer.insert("booleanOperation".into(), json!(boolean_code(op)));
        }
        let source_gradients = n
            .bindings
            .get("sketchSourceGradients")
            .and_then(|raw| serde_json::from_str::<Value>(raw).ok());
        let bitmap_paint = (class == "bitmap")
            .then(|| n.fills.iter().position(|p| p.kind == "image"))
            .flatten();
        // Official Sketch overrides every per-run `MSAttributedStringColorAttribute`
        // when a text layer also carries an enabled `style.fills` entry. When a
        // text layer has multiple distinct run colors and only solid fallback
        // fills (no gradient/image paint), keep `style.fills` empty so per-run
        // colors survive in Sketch (#4658).
        let omit_multicolor_text_solid_fills =
            class == "text" && n.fills.iter().all(|p| !p.visible || p.kind == "solid") && {
                let mut distinct_run_colors = BTreeSet::new();
                for run in &n.text_runs {
                    if let Some(c) = run.color.as_deref().filter(|c| !c.is_empty()) {
                        distinct_run_colors.insert(c);
                    }
                }
                distinct_run_colors.len() > 1
            };
        let fills: Vec<Value> = n
            .fills
            .iter()
            .enumerate()
            .map(|(index, p)| -> Result<Option<Value>> {
                if Some(index) == bitmap_paint
                    || omit_multicolor_text_solid_fills
                    || (class == "symbolInstance"
                        && (matches!(
                            p.id.as_str(),
                            SKETCH_SYMBOL_BACKGROUND | SKETCH_MASTER_STYLE_FILL
                        ) || (p.id != SKETCH_INSTANCE_TINT
                            && sketch_binding(doc, n, "sketchGhentInstanceFill") != Some("true"))))
                    || (class == "symbolMaster"
                        && matches!(
                            p.id.as_str(),
                            SKETCH_SYMBOL_BACKGROUND | SKETCH_MASTER_STYLE_FILL
                        ))
                {
                    // Inherited master backgrounds live on the symbolMaster;
                    // modern Ghent symbolInstance container fills and legacy
                    // SKETCH_INSTANCE_TINT fills both export in style.fills (#4657).
                    return Ok(None);
                }
                if p.kind == "diamond" {
                    // Sketch gradients: 1 linear, 2 radial, 3 angular — no
                    // diamond; radial is the nearest visual approximation.
                    note_lossy(&mut lossy, "fill-diamond->radial");
                }
                if p.kind == "radial" {
                    let transform = p.transform.unwrap_or_default();
                    let primary = crate::math::Point::new(
                        transform.0[0] * n.width,
                        transform.0[1] * n.height,
                    );
                    let cross = crate::math::Point::new(
                        transform.0[2] * n.width,
                        transform.0[3] * n.height,
                    );
                    if (primary.x * cross.x + primary.y * cross.y).abs()
                        > 1e-10 * primary.length() * cross.length()
                    {
                        note_lossy(&mut lossy, "fill-radial-skew-approximated");
                    }
                }
                let original =
                    extended_fills::restore(n, p, images.color_settings.unwrap_or_default())?;
                let Some(mut part) = export_source_paint(p, images, [n.width, n.height], original)?
                else {
                    return Ok(None);
                };
                if let Some(source) = source_gradients
                    .as_ref()
                    .and_then(|source| source.get(index.to_string()))
                    && source
                        .get("paint")
                        .and_then(|value| serde_json::from_value::<Paint>(value.clone()).ok())
                        .as_ref()
                        == Some(p)
                {
                    part["gradient"] = source["gradient"].clone();
                }
                Ok(Some(part))
            })
            .collect::<Result<Vec<_>>>()?
            .into_iter()
            .flatten()
            .collect();
        // Pattern tile scales and dropped noise parts ride bindings; splice
        // them back so the exported parts byte-match the imported source
        // (indices address the admitted-paint sequence recorded on import).
        let pattern_scale = n
            .bindings
            .get("sketchSourcePatternScale")
            .and_then(|raw| serde_json::from_str::<Value>(raw).ok());
        let noise_parts = n
            .bindings
            .get("sketchSourceNoiseFills")
            .and_then(|raw| serde_json::from_str::<Value>(raw).ok());
        let mut fills = fills;
        if let Some(scales) = &pattern_scale {
            for (index, part) in fills.iter_mut().enumerate() {
                let Some(entry) = scales.get(format!("fills-{index}")) else {
                    continue;
                };
                let current = n.fills.get(index);
                if let Some(scale) = pattern_scale_splice(entry, current, images) {
                    part["patternTileScale"] = scale;
                }
            }
        }
        if let Some(noise) = noise_parts.as_ref().and_then(|n| n.as_object()) {
            let mut inserts: Vec<(usize, &Value)> = noise
                .iter()
                .filter_map(|(key, part)| {
                    key.strip_prefix("fills-")?
                        .parse::<usize>()
                        .ok()
                        .map(|position| (position, part))
                })
                .collect();
            inserts.sort_by_key(|(position, _)| *position);
            for (position, part) in inserts {
                if inactive_retained_noise(n, part, false) {
                    copy_inactive_noise(part, fills.get_mut(position));
                    continue;
                }
                let at = position.min(fills.len());
                fills.insert(at, part.clone());
            }
        }
        // Native image patterns can carry one scale, but not an inter-cell
        // gap or a separate rotation. Record each loss once for cold import.
        for paint in n.fills.iter().chain(n.strokes.iter().map(|s| &s.paint)) {
            if paint.kind == "image"
                && let Some(tile) = paint.tile.as_ref().filter(|t| t.is_active())
            {
                if tile.spacing != [0., 0.] {
                    note_lossy(&mut lossy, "pattern-tile-spacing-omitted");
                }
                if tile.rotation != 0. {
                    note_lossy(&mut lossy, "pattern-tile-rotation-omitted");
                }
            }
        }
        for paint in &n.fills {
            if let Some(tile) = &paint.tile
                && tile.is_active()
                && sketch_pattern_scale(
                    paint,
                    paint
                        .image
                        .as_deref()
                        .and_then(|uri| images.image_extent(uri)),
                )
                .is_none()
            {
                note_lossy(
                    &mut lossy,
                    "pattern-tile-stagger/offset/size-not-expressible",
                );
                break;
            }
        }
        let SketchStyleParts {
            mut borders,
            shadows,
            inner_shadows,
            mut blur,
            additional_blurs,
            mut border_options,
        } = export_style_parts(
            &n.strokes,
            &n.effects,
            &mut lossy,
            images,
            [n.width, n.height],
            true,
            world,
        )?;
        // Restore open-circle (4) and open-square (6) endpoint marker codes
        // losslessly when the layer's stroke still carries Circle/Square (#4654).
        if let Some(saved_markers) = sketch_binding(doc, n, "sketchSourceMarkerTypes")
            .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
            && let Some(first_stroke) = n.strokes.first()
            && let Some(opts) = border_options.as_object_mut()
        {
            for (slot, key, marker) in [
                ("start", "startMarkerType", first_stroke.start_marker),
                ("end", "endMarkerType", first_stroke.end_marker),
            ] {
                match (saved_markers.get(slot).and_then(Value::as_i64), marker) {
                    (Some(4), crate::stroke::Marker::Circle) => {
                        opts.insert(key.into(), json!(4));
                    }
                    (Some(6), crate::stroke::Marker::Square) => {
                        opts.insert(key.into(), json!(6));
                    }
                    _ => {}
                }
            }
        }
        if let Some(weights) = crate::individual_stroke::active_weights(n) {
            for (border, stroke) in borders.iter_mut().zip(&n.strokes) {
                if stroke.side_weights.is_none() {
                    write_sketch_sides(border, weights, stroke.width);
                }
            }
        }
        if let Some(positions) = n
            .bindings
            .get("sketchOpenBorderPositions")
            .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        {
            for (index, (border, stroke)) in borders.iter_mut().zip(&n.strokes).enumerate() {
                let index = index.to_string();
                let source = &positions[&index];
                if stroke.align == "center"
                    && source["width"].as_f64() == Some(stroke.width)
                    && let Some(position @ (1 | 2)) = source["position"].as_u64()
                {
                    border["position"] = json!(position);
                }
            }
        }
        if let Some(sources) = n
            .bindings
            .get("sketchSourceStrokeGradients")
            .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        {
            for (index, stroke) in n.strokes.iter().enumerate() {
                if let Some(source) = sources.get(index.to_string())
                    && source
                        .get("paint")
                        .and_then(|value| serde_json::from_value::<Paint>(value.clone()).ok())
                        .as_ref()
                        == Some(&stroke.paint)
                    && (stroke.paint.kind == "linear"
                        || source
                            .get("size")
                            .and_then(|v| serde_json::from_value::<[f64; 2]>(v.clone()).ok())
                            == Some([n.width, n.height]))
                {
                    borders[index]["gradient"] = source["gradient"].clone();
                }
            }
        }
        let mut source_blurs = None;
        let mut keep_legacy_group_blur = false;
        if let Some(source) = n
            .bindings
            .get("sketchSourceBlur")
            .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        {
            if source
                .get("effects")
                .and_then(|value| serde_json::from_value::<Vec<Effect>>(value.clone()).ok())
                .as_ref()
                == Some(&blur_projection(&n.effects))
            {
                blur = source["blur"].clone();
                source_blurs = source.get("blurs").filter(|v| v.is_array()).cloned();
                // Mirroring an inactive legacy field into the modern list
                // makes Sketch render it. Keep the original storage form.
                keep_legacy_group_blur = class == "group"
                    && n.kind == "group"
                    && source_blurs.is_none()
                    && sketch_blur_enabled(&blur)
                    && blur_projection(&n.effects).is_empty();
            } else if n.effects.iter().any(|e| e.glass.is_some())
                && let Some((parts, had_array)) = edited_glass_blurs(
                    &source,
                    &n.effects,
                    images.color_settings.unwrap_or_default(),
                )
            {
                if let Some(first) = parts.first() {
                    blur = first.clone();
                }
                if had_array || parts.len() > 1 {
                    source_blurs = Some(Value::Array(parts));
                }
            }
        }
        // Border-side twin of the fill splice: pattern tile scales and noise
        // parts return at their recorded admitted-borders positions.
        if let Some(scales) = &pattern_scale {
            for (index, part) in borders.iter_mut().enumerate() {
                let Some(entry) = scales.get(format!("borders-{index}")) else {
                    continue;
                };
                let current = n.strokes.get(index).map(|stroke| &stroke.paint);
                if let Some(scale) = pattern_scale_splice(entry, current, images) {
                    part["patternTileScale"] = scale;
                }
            }
        }
        if let Some(noise) = noise_parts.as_ref().and_then(|n| n.as_object()) {
            let mut inserts: Vec<(usize, &Value)> = noise
                .iter()
                .filter_map(|(key, part)| {
                    key.strip_prefix("borders-")?
                        .parse::<usize>()
                        .ok()
                        .map(|position| (position, part))
                })
                .collect();
            inserts.sort_by_key(|(position, _)| *position);
            for (position, part) in inserts {
                if inactive_retained_noise(n, part, true) {
                    copy_inactive_noise(part, borders.get_mut(position));
                    continue;
                }
                let at = position.min(borders.len());
                borders.insert(at, part.clone());
            }
        }
        // P1-6: shared style reference (style_refs holds the Sketch uuid).
        let mut style = Map::new();
        if let Some(shared) = n
            .style_refs
            .get("textStyle")
            .or_else(|| n.style_refs.get("fills"))
            .or_else(|| n.style_refs.get("sketchSharedStyleID"))
        {
            layer.insert(
                "sharedStyleID".into(),
                json!(sketch_shared_style_id(shared)),
            );
        }
        style.insert("_class".into(), json!("style"));
        let linked_corners = n
            .style_refs
            .get("fills")
            .and_then(|id| doc.design_system.as_ref()?.styles.get(id))
            .and_then(|s| s.sketch_corners.as_ref());
        if let Some(shared) = linked_corners {
            style.insert("skipCorners".into(), json!(!shared.enabled));
        }
        style.insert(
            "windingRule".into(),
            json!(if n.fill_even_odd() { 1 } else { 0 }),
        );
        style.insert(
            "do_objectID".into(),
            json!(sketch_id(&format!("{id}-style"))),
        );
        style.insert("fills".into(), Value::Array(fills));
        style.insert("borders".into(), Value::Array(borders));
        style.insert("shadows".into(), Value::Array(shadows));
        style.insert("innerShadows".into(), Value::Array(inner_shadows));
        if !keep_legacy_group_blur {
            style.insert(
                "blurs".into(),
                source_blurs.unwrap_or_else(|| modern_blurs(&blur, additional_blurs)),
            );
        }
        // Keep the old dictionary for old readers; current Sketch reads blurs.
        style.insert("blur".into(), blur);
        let archived_miter = border_options
            .get("miterLimit")
            .cloned()
            .unwrap_or(json!(10));
        // Sketch 2026 stores endpoint markers on the style itself. Keep the
        // archived borderOptions copy for older readers, but never hide the
        // standard field from native imports.
        if let Some(marker) = border_options.get("startMarkerType") {
            style.insert("startMarkerType".into(), marker.clone());
        }
        if let Some(marker) = border_options.get("endMarkerType") {
            style.insert("endMarkerType".into(), marker.clone());
        }
        style.insert("borderOptions".into(), border_options);
        style.insert("miterLimit".into(), archived_miter);
        // Per-layer color controls ride bindings verbatim when the source
        // archived an enabled part; the default-disabled object covers the
        // kernel-authored case.
        let mut color_controls = n
            .bindings
            .get("sketchSourceColorControls")
            .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
            .unwrap_or_else(|| {
                json!({"_class": "colorControls", "isEnabled": false, "brightness": 0.,
                                       "contrast": 1., "hue": 0., "saturation": 1.})
            });
        if let Some(effect) = n.effects.iter().find(|e| e.kind == "color-controls") {
            if n.effects
                .iter()
                .filter(|e| e.kind == "color-controls")
                .count()
                > 1
            {
                note_lossy(&mut lossy, "multiple-color-controls-collapsed");
            }
            if let Some(controls) = effect.color_controls {
                color_controls["isEnabled"] = json!(effect.visible);
                color_controls["brightness"] = json!(controls.brightness);
                color_controls["contrast"] = json!(controls.contrast);
                color_controls["saturation"] = json!(controls.saturation);
                color_controls["hue"] = json!(controls.hue);
            }
        } else if n.bindings.contains_key("sketchColorControlsModeled") {
            color_controls["isEnabled"] = json!(false);
        }
        if let Some(fields) = n
            .bindings
            .get("sketchInactiveNoiseMetadata")
            .and_then(|v| serde_json::from_str::<Value>(v).ok())
            .and_then(|v| v.as_object().cloned())
        {
            for (key, values) in fields {
                if let Some((parts, index)) = key.split_once('-')
                    && matches!(parts, "fills" | "borders")
                    && let Ok(index) = index.parse::<usize>()
                    && let Some(part) = style
                        .get_mut(parts)
                        .and_then(Value::as_array_mut)
                        .and_then(|v| v.get_mut(index))
                        .and_then(Value::as_object_mut)
                {
                    for field in ["noiseIndex", "noiseIntensity", "noiseFillType"] {
                        if let Some(value) = values.get(field) {
                            part.insert(field.into(), value.clone());
                        }
                    }
                }
            }
        }
        style.insert("colorControls".into(), color_controls);
        // Ghent renders the saved per-placement radius before its first
        // relayout. A source symbol's radius cannot describe every instance.
        if (n.kind == "frame" && n.instance.is_none())
            || (class == "symbolInstance" && n.auto_corners)
        {
            let original = sketch_binding(doc, n, "sketchContainerCorners")
                .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
                .filter(|corners| {
                    sketch_container_radii(corners) == Some(n.radii)
                        && (sketch_bool(corners.get("prefersConcentric")) == Some(true))
                            == n.auto_corners
                        && cut_corner_style(corners["style"].as_i64().unwrap_or(0), false)
                            == n.corner_style
                        && sketch_smooth_corner_value(&Value::Null, &json!({"corners":corners}))
                            == n.smoothing
                });
            if let Some(corners) = original {
                style.insert("corners".into(), sketch_corner_receipt(&corners));
            } else if n.auto_corners
                || n.radii != [0.; 4]
                || n.smoothing > 0.
                || n.corner_style.is_some()
            {
                let radii = sketch_corner_list(n.radii);
                style.insert(
                    "corners".into(),
                    json!({
                        "_class":"MSImmutableStyleCorners", "radii":radii,
                        "style":sketch_corner_code(n, false), "smoothing":n.smoothing,
                        "prefersConcentric":n.auto_corners
                    }),
                );
            }
        }
        // The native inspector and individual borders read the style list.
        // Keep the legacy point data below for the rectangle contour.
        if (class == "rectangle"
            && n.radii != [0.; 4]
            && !crate::sketch_round::has_implicit_receipt(doc, n))
            || (class == "rectangle" && linked_corners.is_some_and(|s| s.enabled))
            || (class == "rectangle"
                && sketch_binding(doc, n, crate::sketch_round::RECEIPT) == Some("true"))
            || (matches!(class, "rectangle" | "shapePath") && n.smoothing > 0.)
            || (class == "rectangle"
                && (n.auto_corners || n.corner_style.is_some() || n.corner_styles.is_some()))
        {
            let corner_radii: Vec<f64> = if class == "rectangle" {
                sketch_corner_list(n.radii)
            } else {
                n.bindings
                    .get("sketchPointCornerRadii")
                    .and_then(|s| serde_json::from_str::<Vec<f64>>(s).ok())
                    .filter(|v| !v.is_empty())
                    .unwrap_or_else(|| vec![0.])
            };
            style.insert(
                "corners".into(),
                json!({
                    "_class": "MSImmutableStyleCorners",
                    "radii": corner_radii,
                    "style": sketch_corner_code(n, false),
                    "prefersConcentric": n.auto_corners,
                    "smoothing": n.smoothing,
                }),
            );
        }
        style.insert(
            "contextSettings".into(),
            json!({"_class": "graphicsContextSettings",
                                          "blendMode": blend_code(&n.blend), "opacity": n.opacity.clamp(0., 1.),
                                          "isProgressive": false}),
        );
        if let Some(fade) = n
            .bindings
            .get(SKETCH_FADE)
            .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        {
            restore_fade(style.get_mut("contextSettings").unwrap(), &fade);
        }
        if let Some(fade) = &n.sketch_fade {
            fade.write(style.get_mut("contextSettings").unwrap());
        }
        layer.insert("style".into(), Value::Object(style));
        if n.kind == "frame" && n.instance.is_none() {
            crate::sketch::rulers::export(doc, id, &n.guides, &mut layer);
        }
        // Sketch has no pass-through container: `blend_code` writes the group
        // as Normal, so the group isolates its children and a child blend mode
        // no longer reaches the content behind the group. Name this group and
        // the affected descendant blend modes so the reopened appearance
        // difference is attributed to the layer that causes it instead of
        // arriving as one generic compatibility notice.
        if n.blend == "pass-through" && !n.children.is_empty() {
            let mut modes = BTreeSet::new();
            collect_pass_through_descendant_blends(doc, n, &mut modes);
            if modes.is_empty() {
                note_lossy(&mut lossy, PASS_THROUGH_GROUP_NOTE);
            } else {
                note_lossy(&mut lossy, &pass_through_group_note(&n.name, &modes));
            }
        }
        if n.graphic {
            layer.insert("groupBehavior".into(), json!(2));
            layer.insert("clippingBehavior".into(), json!(if n.clip { 1 } else { 2 }));
        }
        match class {
            "rectangle" => {
                layer.insert(
                    "fixedRadius".into(),
                    json!(if n.radii.iter().all(|r| *r == n.radii[0]) {
                        export_sketch_radius(n.radii[0])
                    } else {
                        0.
                    }),
                );
                let points = ["{0, 0}", "{1, 0}", "{1, 1}", "{0, 1}"].into_iter().zip(n.radii.map(export_sketch_radius)).enumerate().map(|(i,(point, radius))| {
                    let mut entry = json!({"_class":"curvePoint","point":point,"cornerRadius":radius,"curveMode":1,"hasCurveFrom":false,"hasCurveTo":false});
                    if let Some(styles) = &n.corner_styles {
                        use crate::scene::CornerStyle::*;
                        entry["cornerStyle"] = json!(match styles[(i + 1) % 4] {
                            None => 0, Some(InsideArc) => 1, Some(Angled) => 2, Some(InsideSquare) => 3,
                        });
                    } else if n.corner_style.is_some() {
                        entry["cornerStyle"] = json!(sketch_corner_code(n, true));
                    }
                    entry
                }).collect::<Vec<_>>();
                layer.insert("points".into(), json!(points));
                // A rectangle is a closed contour. Sketch's rectangle carries
                // isClosed, and Sketch 2026 writes true when it re-saves.
                // Readers that treat a missing flag as false keep four
                // vertices and only three segments, so the edge back to the
                // first point — and the two corners on that edge — disappear.
                // Open shapePaths still write their own isClosed below.
                layer.insert("isClosed".into(), json!(true));
                layer.insert("needsConversion".into(), json!(false));
                if n.radii != [0.; 4] || n.smoothing > 0. {
                    layer.insert("hasConvertedToNewRoundCorners".into(), json!(true));
                }
                if n.smoothing > 0. {
                    layer.insert("pointRadiusBehaviour".into(), json!(2));
                    layer.insert("pointsRadiusBehaviour".into(), json!(1));
                }
            }
            "artboard" | "symbolMaster" => {
                layer.insert("clippingBehavior".into(), json!(if n.clip { 1 } else { 2 }));
                layer.insert("hasBackgroundColor".into(), json!(false));
                layer.insert(
                    "includeBackgroundColorInExport".into(),
                    json!(
                        n.bindings
                            .get("sketchOmitFrameFillInExport")
                            .is_none_or(|v| v != "true")
                    ),
                );
                layer.insert(
                    "backgroundColor".into(),
                    hex_to_rgba("#ffffff", 0., images.color_settings.unwrap_or_default())?,
                );
                layer.insert(
                    "isFlowHome".into(),
                    json!(images.flow_homes.contains(&n.id)),
                );
                layer.insert("includeInCloudUpload".into(), json!(true));
                layer.insert("presetItemType".into(), json!(0));
                layer.insert("resizesContent".into(), json!(false));
                export_sketch_layout_grids(n, &mut layer, &mut lossy);
                if class == "symbolMaster" {
                    // 21 号 P1-5: master export. overrideProperties needs the
                    // authoring-side property inventory which the kernel
                    // models differently (Component.properties/variants);
                    // that payload travels in userInfo for lossless trips.
                    layer.insert(
                        "symbolID".into(),
                        json!(
                            n.bindings
                                .get("symbolID")
                                .map(String::as_str)
                                .unwrap_or(&sketch_id(id))
                        ),
                    );
                    layer.insert("allowsOverrides".into(), json!(true));
                    let include_background =
                        sketch_binding(doc, n, "sketchIncludeBackgroundInInstance")
                            .is_none_or(|value| value == "true");
                    layer.insert(
                        "includeBackgroundColorInInstance".into(),
                        json!(include_background),
                    );
                    if let Some(paint) = n
                        .fills
                        .iter()
                        .find(|paint| paint.id == SKETCH_SYMBOL_BACKGROUND)
                    {
                        layer.insert("hasBackgroundColor".into(), json!(paint.visible));
                        layer.insert(
                            "backgroundColor".into(),
                            hex_to_rgba(
                                &paint.color,
                                paint.opacity,
                                images.color_settings.unwrap_or_default(),
                            )?,
                        );
                    }
                    // P1-12: restore the archived canOverride inventory
                    // imported into bindings; a master authored kernel-side
                    // has none and exports the empty list.
                    let stored_properties = n
                        .bindings
                        .get("sketchOverrideProperties")
                        .and_then(|s| serde_json::from_str::<Value>(s).ok())
                        .filter(|v| v.is_array());
                    match stored_properties {
                        Some(mut properties) => {
                            if n.bindings
                                .get("sketchRemapOverrideProperties")
                                .is_some_and(|flag| flag == "true")
                                && let Some(entries) = properties.as_array_mut()
                            {
                                for property in entries {
                                    let Some((path, field)) = property["overrideName"]
                                        .as_str()
                                        .and_then(|name| name.rsplit_once('_'))
                                    else {
                                        continue;
                                    };
                                    if let Ok(key) = native_override_path(doc, id, path)
                                        && let Some(native) =
                                            exported_override_path(doc, id, &key, None)
                                        && native != path
                                    {
                                        property["overrideName"] =
                                            json!(format!("{native}_{field}"));
                                    }
                                }
                            }
                            layer.insert("overrideProperties".into(), properties);
                        }
                        None => {
                            if n.bindings.contains_key("sketchOverrideProperties") {
                                note_lossy(&mut lossy, "override-properties-binding-unreadable");
                            }
                            layer.insert("overrideProperties".into(), json!([]));
                        }
                    }
                    if let Some(c) = &n.component
                        && (!c.properties.is_empty() || !c.variants.is_empty())
                    {
                        note_lossy(&mut lossy, "component-definition-in-userInfo");
                    }
                }
            }
            "symbolInstance" => {
                // 21 号 P1-5: instance export with the override tree
                // (22 号字典 §5 syntax: "ancestor/layerID_field", bare names
                // import back with the "self" path key).
                if let Some(inst) = &n.instance {
                    layer.insert(
                        "symbolID".into(),
                        json!(exported_symbol_id(doc, &inst.component_id)),
                    );
                    layer.insert("scale".into(), json!(1.));
                    layer.insert("preservesSpaceWhenHidden".into(), json!(false));
                    let fill_color_overrides: BTreeMap<String, Value> =
                        sketch_binding(doc, n, "sketchFillColorOverrides")
                            .and_then(|raw| serde_json::from_str(raw).ok())
                            .unwrap_or_default();
                    let mut values = Vec::new();
                    let mut paint_overrides: BTreeMap<String, BTreeMap<String, Value>> =
                        BTreeMap::new();
                    for (path, fields) in &inst.overrides {
                        for (field, value) in fields {
                            if field == "styleRefs" {
                                let Some(native_path) =
                                    exported_override_path(doc, &inst.component_id, path, Some(n))
                                else {
                                    note_lossy(&mut lossy, "component-override-path-in-userInfo");
                                    continue;
                                };
                                let Some(map) = value.as_object() else {
                                    note_lossy(&mut lossy, "component-overrides-in-userInfo");
                                    continue;
                                };
                                if let Some(id) = map.get("fills").and_then(Value::as_str) {
                                    values.push(json!({"_class":"overrideValue","overrideName":format!("{native_path}_layerStyle"),"value":id}));
                                }
                                if let Some(id) = map.get("textStyle").and_then(Value::as_str) {
                                    values.push(json!({"_class":"overrideValue","overrideName":format!("{native_path}_textStyle"),"value":id}));
                                }
                                if map.contains_key("strokes") && !map.contains_key("fills")
                                    || map.contains_key("effects") && !map.contains_key("fills")
                                {
                                    note_lossy(&mut lossy, "component-overrides-in-userInfo");
                                }
                                continue;
                            }
                            if field == "fills"
                                && let Some(receipt) = fill_color_overrides.get(path)
                                && !fields.contains_key("strokes")
                                && !fields.contains_key("effects")
                            {
                                let Some(native_path) =
                                    exported_override_path(doc, &inst.component_id, path, Some(n))
                                else {
                                    note_lossy(&mut lossy, "component-override-path-in-userInfo");
                                    continue;
                                };
                                let Some(paint) =
                                    serde_json::from_value::<Vec<Paint>>(value.clone())
                                        .ok()
                                        .and_then(|mut paints| {
                                            paints.drain(..).find(|paint| paint.kind == "solid")
                                        })
                                else {
                                    note_lossy(&mut lossy, "component-overrides-in-userInfo");
                                    continue;
                                };
                                let mut color = hex_to_rgba(
                                    &paint.color,
                                    paint.opacity,
                                    images.color_settings.unwrap_or_default(),
                                )?;
                                if let Some(swatch) =
                                    receipt.get("swatchID").and_then(Value::as_str)
                                {
                                    color["swatchID"] = json!(swatch);
                                }
                                values.push(json!({
                                    "_class": "overrideValue",
                                    "overrideName": format!("{native_path}_fillColor"),
                                    "value": color,
                                }));
                                continue;
                            }
                            if matches!(field.as_str(), "fills" | "strokes" | "effects") {
                                paint_overrides
                                    .entry(path.clone())
                                    .or_default()
                                    .insert(field.clone(), value.clone());
                                continue;
                            }
                            let canonical = crate::components::FIELDS.contains(&field.as_str())
                                || matches!(field.as_str(), "swapComponent" | "propertyValues");
                            let mut native_value = value.clone();
                            let name = if canonical {
                                let native_field = match field.as_str() {
                                    "text" => "stringValue",
                                    "visible" => "isVisible",
                                    "swapComponent" => "symbolID",
                                    _ => {
                                        note_lossy(&mut lossy, "component-overrides-in-userInfo");
                                        continue;
                                    }
                                };
                                let Some(native_path) =
                                    exported_override_path(doc, &inst.component_id, path, Some(n))
                                else {
                                    note_lossy(&mut lossy, "component-override-path-in-userInfo");
                                    continue;
                                };
                                if field == "swapComponent" {
                                    if let Some(id) = value.as_str() {
                                        native_value = json!(exported_symbol_id(doc, id));
                                    }
                                }
                                format!("{native_path}_{native_field}")
                            } else if path == "self" {
                                field.clone()
                            } else {
                                format!("{path}/{field}")
                            };
                            let exported = match &native_value {
                                Value::String(s) => {
                                    // 22 号字典 §5 image 覆盖: a data-URI string
                                    // under an `*_image` field archives as an
                                    // images/ blob plus a file reference.
                                    if field.ends_with("_image")
                                        && let Some((member, _)) = images.image_reference(s)?
                                    {
                                        Some(json!({"_class": "MSJSONFileReference",
                                                    "_ref_class": "MSImageData",
                                                    "_ref": member}))
                                    } else {
                                        Some(json!(s))
                                    }
                                }
                                Value::Number(nb) => Some(json!(nb)),
                                Value::Bool(b) => Some(json!(b)),
                                Value::Object(_) => {
                                    let converted = sketch_override_value_to_native(value, images)?;
                                    if converted.is_none() {
                                        note_lossy(
                                            &mut lossy,
                                            &format!("override-{path}-{field}-object-dropped"),
                                        );
                                    }
                                    converted
                                }
                                Value::Null | Value::Array(_) => {
                                    // Null/array override values have no
                                    // archived Sketch form; report instead of
                                    // dropping silently.
                                    note_lossy(
                                        &mut lossy,
                                        &format!("override-{path}-{field}-value-dropped"),
                                    );
                                    None
                                }
                            };
                            if let Some(v) = exported {
                                values.push(json!({
                                    "_class": "overrideValue", "overrideName": name,
                                    "value": v
                                }));
                            }
                        }
                    }
                    for (path, parts) in paint_overrides {
                        if path == "$root" {
                            continue;
                        }
                        let Some(native_path) =
                            exported_override_path(doc, &inst.component_id, &path, Some(n))
                        else {
                            note_lossy(&mut lossy, "component-override-path-in-userInfo");
                            continue;
                        };
                        let Some(master) =
                            override_target_node(doc, &inst.component_id, &path, Some(n))
                        else {
                            note_lossy(&mut lossy, "component-override-path-in-userInfo");
                            continue;
                        };
                        // Sketch replaces the entire layer style. Copy the
                        // master parts that this override does not mention so
                        // a fill-only override cannot erase borders/shadows.
                        let fills = match parts.get("fills") {
                            Some(value) => serde_json::from_value::<Vec<Paint>>(value.clone())
                                .map_err(|_| ())
                                .ok(),
                            None => Some(master.fills.clone()),
                        };
                        let strokes = match parts.get("strokes") {
                            Some(value) => serde_json::from_value::<Vec<Stroke>>(value.clone())
                                .map_err(|_| ())
                                .ok(),
                            None => Some(master.strokes.clone()),
                        };
                        let effects = match parts.get("effects") {
                            Some(value) => serde_json::from_value::<Vec<Effect>>(value.clone())
                                .map_err(|_| ())
                                .ok(),
                            None => Some(master.effects.clone()),
                        };
                        let (Some(fills), Some(strokes), Some(effects)) = (fills, strokes, effects)
                        else {
                            note_lossy(&mut lossy, "component-overrides-in-userInfo");
                            continue;
                        };
                        let has_shared_layer_style = inst
                            .overrides
                            .get(&path)
                            .and_then(|fields| fields.get("styleRefs"))
                            .and_then(|refs| refs.get("fills"))
                            .and_then(Value::as_str)
                            .is_some();
                        if (has_shared_layer_style
                            || master.kind == "image"
                            || sketch_binding(doc, master, "sketchSourceBitmap") == Some("true"))
                            && !parts.contains_key("strokes")
                            && !parts.contains_key("effects")
                            && let Some(img_uri) = fills
                                .iter()
                                .find(|p| p.kind == "image")
                                .and_then(|p| p.image.as_deref())
                            && let Some((member, _)) = images.image_reference(img_uri)?
                        {
                            values.push(json!({
                                "_class": "overrideValue",
                                "overrideName": format!("{native_path}_image"),
                                "value": {
                                    "_class": "MSJSONFileReference",
                                    "_ref_class": "MSImageData",
                                    "_ref": member,
                                },
                            }));
                            continue;
                        }
                        let override_size = [master.width.max(1e-6), master.height.max(1e-6)];
                        let SketchStyleParts {
                            borders,
                            shadows,
                            inner_shadows,
                            blur,
                            border_options,
                            ..
                        } = export_style_parts(
                            &strokes,
                            &effects,
                            &mut lossy,
                            images,
                            override_size,
                            false,
                            Transform::default(),
                        )?;
                        let override_miter = border_options
                            .get("miterLimit")
                            .cloned()
                            .unwrap_or(json!(10));
                        let override_controls = effects.iter().find(|e| e.kind == "color-controls").and_then(|e| e.color_controls.map(|c| {
                            json!({"_class":"colorControls","isEnabled":e.visible,"brightness":c.brightness,"contrast":c.contrast,"saturation":c.saturation,"hue":c.hue})
                        })).unwrap_or_else(|| json!({"_class":"colorControls","isEnabled":false,"brightness":0.,"contrast":1.,"saturation":1.,"hue":0.}));
                        let mut paints = Vec::new();
                        for paint in &fills {
                            if let Some(part) = export_paint(paint, images, override_size)? {
                                paints.push(part);
                            }
                        }
                        values.push(json!({
                            "_class":"overrideValue",
                            "overrideName":format!("{native_path}_layerStyle"),
                            "value":{"_class":"style","fills":paints,"borders":borders,"shadows":shadows,"innerShadows":inner_shadows,"blur":blur,"borderOptions":border_options,"miterLimit":override_miter,"colorControls":override_controls}
                        }));
                    }
                    // Boolean and instance-swap component properties are real
                    // Sketch overrides too. FIG property values otherwise
                    // round-trip as text only and silently revert on reimport.
                    if let Some(component) = doc
                        .nodes
                        .get(&inst.component_id)
                        .and_then(|master| master.component.as_ref())
                    {
                        let mut emitted: BTreeSet<String> = values
                            .iter()
                            .filter_map(|entry| {
                                entry
                                    .get("overrideName")
                                    .and_then(Value::as_str)
                                    .map(str::to_owned)
                            })
                            .collect();
                        for (id, property) in &component.properties {
                            if property.unbound {
                                continue;
                            }
                            let value = inst
                                .property_values
                                .get(id)
                                .unwrap_or(&property.default_value);
                            let (suffix, native) = match property.kind {
                                crate::components::PropertyKind::Boolean => {
                                    ("isVisible", Some(json!(value.as_bool().unwrap_or(false))))
                                }
                                crate::components::PropertyKind::InstanceSwap => (
                                    "symbolID",
                                    value
                                        .as_str()
                                        .map(|swap| json!(exported_symbol_id(doc, swap))),
                                ),
                                crate::components::PropertyKind::Text => continue,
                            };
                            let Some(native) = native else {
                                note_lossy(&mut lossy, "component-property-value-in-userInfo");
                                continue;
                            };
                            for target in
                                std::iter::once(&property.target_key).chain(&property.also_targets)
                            {
                                let Some(native_path) = exported_override_path(
                                    doc,
                                    &inst.component_id,
                                    target,
                                    Some(n),
                                ) else {
                                    note_lossy(&mut lossy, "component-override-path-in-userInfo");
                                    continue;
                                };
                                let name = format!("{native_path}_{suffix}");
                                if !emitted.insert(name.clone()) {
                                    continue;
                                }
                                values.push(json!({
                                    "_class": "overrideValue",
                                    "overrideName": name,
                                    "value": native,
                                }));
                            }
                        }
                    }
                    // Sketch draws instance text from stringValue. A caption
                    // that exists only as a component property has no such
                    // record, so the master string comes back. Explicit text
                    // overrides are already in `values` and are left alone.
                    for (path, fields) in crate::components::property_text_export_overrides(
                        doc,
                        &inst.component_id,
                        &inst.property_values,
                        &inst.overrides,
                    ) {
                        let Some(text) = fields.get("text").and_then(Value::as_str) else {
                            continue;
                        };
                        let Some(native_path) =
                            exported_override_path(doc, &inst.component_id, &path, Some(n))
                        else {
                            note_lossy(&mut lossy, "component-override-path-in-userInfo");
                            continue;
                        };
                        values.push(json!({
                            "_class": "overrideValue",
                            "overrideName": format!("{native_path}_stringValue"),
                            "value": text,
                        }));
                    }
                    if let Some(raw_stale) = n.bindings.get("sketchStaleOverrides")
                        && let Ok(stale_entries) = serde_json::from_str::<Vec<Value>>(raw_stale)
                    {
                        let mut emitted_names: BTreeSet<String> = values
                            .iter()
                            .filter_map(|v| {
                                v.get("overrideName")
                                    .and_then(Value::as_str)
                                    .map(str::to_owned)
                            })
                            .collect();
                        for entry in stale_entries {
                            let Some(ov_name) = entry.get("overrideName").and_then(Value::as_str)
                            else {
                                continue;
                            };
                            if !emitted_names.insert(ov_name.to_owned()) {
                                continue;
                            }
                            let Some(raw_val) = entry.get("value") else {
                                continue;
                            };
                            let exported_val = if ov_name.ends_with("_image")
                                && let Some(uri) = raw_val.as_str()
                                && let Some((member, _)) = images.image_reference(uri)?
                            {
                                json!({
                                    "_class": "MSJSONFileReference",
                                    "_ref_class": "MSImageData",
                                    "_ref": member,
                                })
                            } else {
                                raw_val.clone()
                            };
                            values.push(json!({
                                "_class": "overrideValue",
                                "overrideName": ov_name,
                                "value": exported_val,
                            }));
                        }
                    }
                    layer.insert("overrideValues".into(), Value::Array(values));
                }
            }
            "shapeGroup" => {
                // Boolean groups: winding rides in bindings when even-odd
                // (the kernel boolean group itself carries no winding slot).
                // A split multi-contour vector carries its fill rule directly.
                let even_odd = contour_split.is_some() && n.fill_even_odd()
                    || n.bindings.get("sketchWindingRule").map(String::as_str) == Some("evenodd");
                layer.insert("windingRule".into(), json!(if even_odd { 1 } else { 0 }));
            }
            "oval" | "star" | "polygon" => {
                layer.insert("numberOfPoints".into(), json!(n.points));
                if class == "star" {
                    layer.insert("radius".into(), json!(n.inner_radius));
                }
                let full_circle = n.arc.as_ref().is_some_and(|arc| {
                    arc.inner_radius == 0. && arc.sweep_angle.abs() == std::f64::consts::TAU
                });
                if n.arc.is_some() && !(class == "oval" && full_circle) {
                    return Err(Error::Unsupported(
                        "Sketch parametric arc export requires an explicit vector conversion"
                            .into(),
                    ));
                }
                if n.corner_radius != 0. && class == "oval" {
                    return Err(Error::Unsupported(
                        "Sketch rounded oval export requires an explicit vector conversion".into(),
                    ));
                }
                let points: Vec<Value> = if class == "oval" {
                    let k = 0.5522847498307936 / 2.;
                    [([1.,0.5],[1.,0.5-k],[1.,0.5+k]),([0.5,1.],[0.5+k,1.],[0.5-k,1.]),
                        ([0.,0.5],[0.,0.5+k],[0.,0.5-k]),([0.5,0.],[0.5-k,0.],[0.5+k,0.])]
                        .into_iter().map(|(at,incoming,outgoing)|json!({"_class":"curvePoint","point":format!("{{{}, {}}}",at[0],at[1]),
                            "curveTo":format!("{{{}, {}}}",incoming[0],incoming[1]),"curveFrom":format!("{{{}, {}}}",outgoing[0],outgoing[1]),
                            "curveMode":2,"hasCurveFrom":true,"hasCurveTo":true,"cornerRadius":0.})).collect()
                } else {
                    let count = n.points.clamp(3, 128) * if class == "star" { 2 } else { 1 };
                    (0..count).map(|i| {let angle=i as f64*std::f64::consts::TAU/count as f64-std::f64::consts::FRAC_PI_2;
                        let radius=if class=="star" && i%2!=0 {n.inner_radius} else {1.};
                        json!({"_class":"curvePoint","point":format!("{{{}, {}}}",0.5+0.5*radius*angle.cos(),0.5+0.5*radius*angle.sin()),
                            "curveMode":1,"hasCurveFrom":false,"hasCurveTo":false,
                            // Sketch stores a rounded star/polygon as a native
                            // point radius on every vertex.
                            "cornerRadius":n.corner_radius})}).collect()
                };
                layer.insert("points".into(), json!(points));
                layer.insert("isClosed".into(), json!(true));
                layer.insert("edited".into(), json!(false));
            }
            "shapePath" => {
                // An authored open chain is a shapePath with isClosed false.
                // Treating it as a closed ring drops its handles and invents a
                // closing segment the kernel does not draw.
                let binding_open = n
                    .bindings
                    .get("sketchOpenPath")
                    .is_some_and(|v| v == "true");
                let closed = match n.network.as_ref() {
                    Some(net) if !binding_open && sequential_contour(net, false) => false,
                    _ => !binding_open,
                };
                layer.insert("isClosed".into(), json!(closed));
                // Per-point corner radii imported from a native document
                // ride bindings (the kernel has no per-vertex radius slot)
                // and are restored verbatim here.
                let corner_radii: Vec<f64> = n
                    .bindings
                    .get("sketchPointCornerRadii")
                    .and_then(|s| serde_json::from_str(s).ok())
                    .unwrap_or_default();
                // Curve points are frame-normalized "{x, y}" strings. Local
                // pixel objects are not a Sketch curvePoint and native Sketch
                // refuses the archive. Handles stay f64; only a non-chain is
                // reported, and it is not redrawn as a coarser polyline here.
                let preserved_rounded_points = sketch_binding(doc, n, "sketchSourceRoundedPath")
                    .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
                    .filter(|saved| {
                        let current_sig = n
                            .network
                            .as_ref()
                            .and_then(|net| serde_json::to_string(net.as_ref()).ok());
                        current_sig.as_deref() == saved.get("network").and_then(Value::as_str)
                    })
                    .and_then(|saved| {
                        saved
                            .get("points")
                            .and_then(Value::as_str)
                            .and_then(|raw| serde_json::from_str::<Vec<Value>>(raw).ok())
                    });
                let points = if let Some(native_points) = preserved_rounded_points {
                    native_points
                } else {
                    match n.network.as_ref() {
                        Some(net) => shape_path_curve_points(
                            net,
                            n.width,
                            n.height,
                            closed,
                            &corner_radii,
                            &mut lossy,
                        )?,
                        None => Vec::new(),
                    }
                };
                layer.insert("points".into(), Value::Array(points));
                if n.smoothing > 0. {
                    layer.insert("pointRadiusBehaviour".into(), json!(2));
                    layer.insert("pointsRadiusBehaviour".into(), json!(1));
                    layer.insert("hasConvertedToNewRoundCorners".into(), json!(true));
                }
            }
            "text" => {
                // P0-2: full multi-run attributed string (22 号字典 §4 key
                // set). Kernel run offsets are UTF-16 already, so
                // {location, length} pass through untouched.
                let style = n.text_style.as_ref();
                let absent_default = crate::abeezee_font::exported_absent_face(doc, n);
                let default_font = style.map(|s| s.font_id.as_str()).unwrap_or("default");
                let weight_slots = crate::fig::weight::WeightSlots::read(doc, n);
                let fig_faces =
                    (!weight_slots.names.empty()).then(|| weight_slots.names.source(&n.text_runs));
                let retained_faces = n.bindings.get("sketchSourceFonts").and_then(|raw| {
                    serde_json::from_str::<crate::design_system::FontSource>(raw).ok()
                });
                let source_faces = doc
                    .design_system
                    .as_ref()
                    .and_then(|system| system.font_sources.get(&n.id))
                    .or(retained_faces.as_ref())
                    .or(fig_faces.as_ref());
                let requested_default = if default_font == "default" {
                    if let Some(source) = source_faces {
                        exportable_sketch_source_face(source, source.style.as_deref())
                    } else {
                        absent_default.as_deref()
                    }
                } else {
                    None
                };
                let default_weight = style.map(|s| s.weight).unwrap_or(400.);
                let default_fill = n
                    .fills
                    .iter()
                    .find(|p| p.visible && p.kind == "solid" && !p.color.is_empty())
                    .or_else(|| {
                        n.fills
                            .iter()
                            .find(|p| p.kind == "solid" && !p.color.is_empty())
                    });
                let default_color = default_fill.map(|p| p.color.clone());
                let default_color_alpha = default_fill
                    .filter(|p| p.visible)
                    .map(|p| p.opacity)
                    .unwrap_or(1.);
                let kerning = style
                    .map(|s| s.letter_spacing)
                    .filter(|k| *k != 0.)
                    .unwrap_or_default();
                let alignment = style.map(|s| s.align.as_str()).unwrap_or("start");
                // 22 号字典 §4: run-level keys without a kernel slot ride
                // bindings and are written back onto every segment.
                let vertical_alignment = Some(
                    match style.map(|s| s.vertical_align.as_str()).unwrap_or("top") {
                        "center" => 1,
                        "bottom" => 2,
                        _ => n
                            .bindings
                            .get("sketchTextVerticalAlignment")
                            .and_then(|v| v.parse::<i64>().ok())
                            .unwrap_or(0),
                    },
                );
                let text_transform = n
                    .bindings
                    .get("sketchTextTransform")
                    .and_then(|s| serde_json::from_str::<Value>(s).ok());
                let allows_tightening = n
                    .bindings
                    .get("sketchTextAllowsTightening")
                    .is_some_and(|v| v == "1" || v == "true");
                let saved_underline_styles: BTreeMap<String, i64> =
                    sketch_binding(doc, n, "sketchUnderlineStyles")
                        .and_then(|raw| serde_json::from_str(raw).ok())
                        .unwrap_or_default();
                let saved_line_spacings: BTreeMap<String, f64> =
                    sketch_binding(doc, n, "sketchParagraphLineSpacing")
                        .and_then(|raw| serde_json::from_str(raw).ok())
                        .unwrap_or_default();
                let default_line_spacing = saved_line_spacings
                    .get("default")
                    .or_else(|| saved_line_spacings.get("0"))
                    .copied()
                    .filter(|v| v.is_finite() && *v > 0.);
                let mut attribute = |location: usize,
                                     length: usize,
                                     font: &str,
                                     requested_font: Option<&str>,
                                     size: f64,
                                     weight: f32,
                                     color: Option<&str>,
                                     letter_spacing: f64,
                                     underline: bool,
                                     strikethrough: bool,
                                     case: Option<&crate::font::TextCase>,
                                     paragraph: Option<&crate::font::TextParagraph>,
                                     run: Option<&crate::font::TextRun>,
                                     run_index: Option<usize>|
                 -> Result<Value> {
                    let mut attrs = Map::new();
                    let mut descriptor = sketch_font_descriptor(
                        doc,
                        &mut images.font_weight_axes,
                        font,
                        size,
                        weight,
                        requested_font,
                    );
                    let attrs_font = &mut descriptor["attributes"];
                    // Installed, unembedded faces have no document fvar
                    // table. A named source with an authored weight still
                    // needs its coordinate in the native descriptor.
                    let embedded_static = doc.fonts.contains_key(font)
                        && !images.font_weight_axes.get(font).copied().unwrap_or(false);
                    // A static run can inherit the resolved weight without
                    // owning a variation axis. Only gaps use the layer slot.
                    let explicit = match run {
                        Some(r) => weight_slots.position(r).is_some(),
                        None => weight_slots.layer.is_some(),
                    };
                    if !embedded_static
                        && (explicit
                            || requested_font.is_some()
                                && (run.is_some_and(|r| r.weight.is_some())
                                    || default_weight != 400.))
                    {
                        let number = weight
                            .to_string()
                            .parse::<f64>()
                            .unwrap_or(f64::from(weight));
                        attrs_font["variation"]["2003265652"] = json!(number);
                    }
                    let axes = run
                        .and_then(|r| r.variations.as_deref())
                        .or_else(|| style.map(|s| s.variations.as_slice()))
                        .unwrap_or(&[]);
                    for axis in axes {
                        if let Ok(bytes) = axis.tag.as_bytes().try_into() {
                            attrs_font["variation"][u32::from_be_bytes(bytes).to_string()] =
                                json!(axis.value);
                        }
                    }
                    attrs.insert("MSAttributedStringFontAttribute".into(), descriptor);
                    if let Some(c) = color {
                        let alpha = if run.and_then(|r| r.color.as_deref()).is_some() {
                            1.
                        } else {
                            default_color_alpha
                        };
                        attrs.insert(
                            "MSAttributedStringColorAttribute".into(),
                            hex_to_rgba(c, alpha, images.color_settings.unwrap_or_default())?,
                        );
                    }
                    if letter_spacing != 0. || kerning != 0. {
                        attrs.insert("kerning".into(), json!(letter_spacing));
                    }
                    if underline {
                        let code = run_index
                            .and_then(|idx| saved_underline_styles.get(&idx.to_string()).copied())
                            .or_else(|| saved_underline_styles.get("0").copied())
                            .filter(|&c| c > 0)
                            .unwrap_or(1);
                        attrs.insert("underlineStyle".into(), json!(code));
                    }
                    if strikethrough {
                        attrs.insert("strikethroughStyle".into(), json!(1));
                    }
                    if let Some(v) = vertical_alignment {
                        attrs.insert("textStyleVerticalAlignmentKey".into(), json!(v));
                    }
                    // Official TextTransform enum (0=None/1=Uppercase/
                    // 2=Lowercase): the kernel's authored run case writes
                    // directly; variants Sketch cannot express fall back to
                    // the imported binding payload (their degradation was
                    // already noted at the call site).
                    // A recognized transform belongs to this range. The
                    // imported first run's binding cannot supply a default
                    // for a later Original range or undo a case edit.
                    let effective_case = case
                        .copied()
                        .unwrap_or_else(|| style.map(|s| s.text_case).unwrap_or_default());
                    let case_code = match effective_case {
                        crate::font::TextCase::Upper => Some(1),
                        crate::font::TextCase::Lower => Some(2),
                        _ if text_transform
                            .as_ref()
                            .is_some_and(|t| matches!(t.as_i64(), Some(0..=2))) =>
                        {
                            Some(0)
                        }
                        _ => None,
                    };
                    if let Some(code) = case_code {
                        attrs.insert(
                            "MSAttributedStringTextTransformAttribute".into(),
                            json!(code),
                        );
                    } else if let Some(t) = &text_transform {
                        attrs.insert("MSAttributedStringTextTransformAttribute".into(), t.clone());
                    }
                    let mut para = Map::new();
                    para.insert("_class".into(), json!("paragraphStyle"));
                    para.insert("alignment".into(), json!(paragraph_alignment(alignment)));
                    if let Some(s) = style {
                        // Only authored line heights become fixed Sketch
                        // line heights; the kernel default stays implicit so
                        // Sketch's own font metrics keep rendering.
                        if s.has_fixed_line_height() {
                            let px = s.line_height_at(size);
                            para.insert("minimumLineHeight".into(), json!(px));
                            para.insert("maximumLineHeight".into(), json!(px));
                        }
                        if s.paragraph_spacing != 0. {
                            para.insert("paragraphSpacing".into(), json!(s.paragraph_spacing));
                        }
                    }
                    para.insert(
                        "allowsDefaultTighteningForTruncation".into(),
                        json!(allows_tightening),
                    );
                    if let Some(p) = paragraph {
                        para.insert("alignment".into(), json!(paragraph_alignment(&p.align)));
                        para.insert("minimumLineHeight".into(), json!(p.minimum_line_height));
                        para.insert("maximumLineHeight".into(), json!(p.maximum_line_height));
                        para.insert("paragraphSpacing".into(), json!(p.spacing));
                        para.insert("firstLineHeadIndent".into(), json!(p.indent));
                    }
                    if let Some(ls) = run_index
                        .and_then(|idx| saved_line_spacings.get(&idx.to_string()).copied())
                        .or(default_line_spacing)
                        .filter(|v| v.is_finite() && *v > 0.)
                    {
                        para.insert("lineSpacing".into(), json!(ls));
                    }
                    attrs.insert("paragraphStyle".into(), Value::Object(para));
                    Ok(
                        json!({"_class": "stringAttribute", "attributes": Value::Object(attrs),
                           "location": location, "length": length}),
                    )
                };
                let total = utf16_len(&n.text);
                let mut runs: Vec<_> = n
                    .text_runs
                    .iter()
                    .enumerate()
                    .filter(|(_, r)| r.end > r.start && r.start < total)
                    .collect();
                runs.sort_by_key(|(_, r)| r.start);
                let mut attributes: Vec<Value> = Vec::new();
                let mut cursor = 0usize;
                let mut preserved_runs = Map::new();
                for (index, run) in runs {
                    let start = run.start.min(total);
                    let end = run.end.min(total).max(start);
                    if end <= start {
                        continue;
                    }
                    if run.italic {
                        note_lossy(&mut lossy, "synthetic-text-italic");
                    }
                    if let Some(case) = run.text_case.as_ref()
                        && !matches!(
                            case,
                            crate::font::TextCase::Original
                                | crate::font::TextCase::Upper
                                | crate::font::TextCase::Lower
                        )
                    {
                        note_lossy(
                            &mut lossy,
                            match case {
                                crate::font::TextCase::Title => "text-case-title",
                                crate::font::TextCase::SmallCaps => "text-case-smallcaps",
                                _ => "text-case-smallcaps-forced",
                            },
                        );
                    }
                    if start > cursor {
                        // gap between runs keeps the node-level defaults
                        attributes.push(attribute(
                            cursor,
                            start - cursor,
                            default_font,
                            requested_default,
                            n.font_size,
                            default_weight,
                            default_color.as_deref(),
                            kerning,
                            false,
                            false,
                            None,
                            None,
                            None,
                            None,
                        )?);
                    }
                    let run_font = run.font_id.as_deref().unwrap_or(default_font);
                    let requested_run = if run_font != "default" {
                        None
                    } else if let Some((source, name)) = source_faces.and_then(|source| {
                        source
                            .runs
                            .get(&index.to_string())
                            .map(|name| (source, name.as_str()))
                    }) {
                        exportable_sketch_source_face(source, Some(name))
                    } else if run.font_id.is_some() && source_faces.is_some() {
                        // An explicitly selected built-in face has no source
                        // entry. Inheriting the layer face is a separate choice.
                        None
                    } else {
                        requested_default
                    };
                    if let Some(name) = requested_run {
                        preserved_runs.insert(index.to_string(), json!(name));
                    }
                    attributes.push(attribute(
                        start,
                        end - start,
                        run_font,
                        requested_run,
                        run.font_size.unwrap_or(n.font_size),
                        run.weight.unwrap_or(default_weight),
                        run.color.as_deref().or(default_color.as_deref()),
                        run.letter_spacing.unwrap_or(kerning),
                        run.underline,
                        run.strikethrough,
                        run.text_case.as_ref(),
                        run.paragraph.as_ref(),
                        Some(run),
                        Some(index),
                    )?);
                    cursor = end;
                }
                if cursor < total || attributes.is_empty() {
                    attributes.push(attribute(
                        cursor,
                        total - cursor,
                        default_font,
                        requested_default,
                        n.font_size,
                        default_weight,
                        default_color.as_deref(),
                        kerning,
                        false,
                        false,
                        None,
                        None,
                        None,
                        None,
                    )?);
                }
                if let Some(native_style) = layer.get_mut("style").and_then(Value::as_object_mut) {
                    let mut text_style = json!({"_class":"textStyle","verticalAlignment":vertical_alignment.unwrap_or(0)});
                    // A style-level descriptor is separate from the first
                    // run, which supplies the editable layer defaults.
                    // Older FD files have no receipt of this slot's presence.
                    if let Some(source) = n
                        .bindings
                        .get(SKETCH_STYLE_FONT_RECEIPT)
                        .and_then(|raw| serde_json::from_str::<SketchStyleFontReceipt>(raw).ok())
                        .filter(|source| is_plain_style_font_descriptor(&source.native))
                    {
                        let current_face = requested_default.unwrap_or(default_font);
                        let mut descriptor =
                            if current_face == source.face && default_weight == source.weight {
                                source.native
                            } else {
                                sketch_font_descriptor(
                                    doc,
                                    &mut images.font_weight_axes,
                                    default_font,
                                    n.font_size,
                                    default_weight,
                                    requested_default,
                                )
                            };
                        if n.font_size != source.size {
                            descriptor["attributes"]["size"] = json!(n.font_size);
                        }
                        text_style["encodedAttributes"] =
                            json!({"MSAttributedStringFontAttribute":descriptor});
                    }
                    text_features::export(n, &mut attributes, &mut text_style, &mut lossy);
                    native_style.insert("textStyle".into(), text_style);
                }
                if let Some(name) = requested_default {
                    preserved_source_faces.insert("style".into(), json!(name));
                }
                if !preserved_runs.is_empty() {
                    preserved_source_faces.insert("runs".into(), Value::Object(preserved_runs));
                }
                layer.insert(
                    "attributedString".into(),
                    json!({
                        "_class": "attributedString",
                        "string": n.text,
                        "attributes": attributes
                    }),
                );
                layer.insert("automaticallyDrawOnUnderlyingPath".into(), json!(false));
                layer.insert("dontSynchroniseWithSymbol".into(), json!(false));
                // TextBehaviour is a sizing contract, not a wrap switch. A
                // node without Sizing has fixed authored extents in the kernel.
                let behaviour = sketch_text_behaviour(n);
                if n.sizing.as_ref().is_some_and(|s| {
                    use crate::layout::SizeMode;
                    s.width == SizeMode::Fill
                        || s.height == SizeMode::Fill
                        || (s.width == SizeMode::Hug && s.height != SizeMode::Hug)
                }) {
                    note_lossy(&mut lossy, "text-sizing-not-representable-in-native-sketch");
                }
                if style.is_some_and(|s| s.wrap) != (behaviour != 0) {
                    note_lossy(
                        &mut lossy,
                        "text-wrap-in-userInfo-native-sketch-may-wrap-differently",
                    );
                }
                layer.insert("textBehaviour".into(), json!(behaviour));
                // lineSpacingBehaviour: stored binding wins; a custom line
                // height (written as fixed min/maxLineHeight above) derives
                // 3 (自定义), everything else keeps the fig2sketch default 2
                // ("more or less a version number", sketchformat/text.py).
                let spacing_behaviour = n
                    .bindings
                    .get("sketchLineSpacingBehaviour")
                    .and_then(|s| s.parse::<i64>().ok())
                    .unwrap_or(
                        if style.is_some_and(|s| s.line_box_baseline == "sketch-font-leading") {
                            1
                        } else if style.is_some_and(|s| {
                            s.line_box_baseline == "sketch-fixed-advance"
                                || s.has_fixed_line_height()
                        }) {
                            3
                        } else {
                            2
                        },
                    );
                layer.insert("lineSpacingBehaviour".into(), json!(spacing_behaviour));
                layer.insert(
                    "glyphBounds".into(),
                    json!(format!("{{0, 0, {}, {}}}", n.width, n.height)),
                );
            }
            "bitmap" => {
                if let Some(paint) = bitmap_paint.and_then(|index| n.fills.get(index))
                    && let Some(uri) = paint.image.as_deref()
                    && let Some((member, _)) = images.image_reference(uri)?
                {
                    layer.insert(
                        "image".into(),
                        json!({"_class": "MSJSONFileReference",
                                        "_ref_class": "MSImageData", "_ref": member}),
                    );
                    let mask = paint
                        .transform
                        .and_then(sketch_bitmap_clipping_mask_from_transform)
                        .map(|[cx, cy, cw, ch]| format!("{{{{{cx}, {cy}}}, {{{cw}, {ch}}}}}"))
                        .unwrap_or_else(|| "{{0, 0}, {1, 1}}".into());
                    layer.insert("clippingMask".into(), json!(mask));
                }
            }
            "slice" => {
                if let Some(color) = sketch_binding(doc, n, "sliceBackgroundColor")
                    .map(str::trim)
                    .filter(|c| !c.is_empty())
                {
                    let rgba = sketch_binding(doc, n, "sketchSliceBackgroundColorRaw")
                        .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
                        .filter(|raw| color_hex(raw).eq_ignore_ascii_case(color))
                        .map(Ok)
                        .unwrap_or_else(|| {
                            hex_to_rgba(color, 1., images.color_settings.unwrap_or_default())
                        })?;
                    layer.insert("hasBackgroundColor".into(), json!(true));
                    layer.insert("backgroundColor".into(), rgba);
                } else {
                    layer.insert("hasBackgroundColor".into(), json!(false));
                }
            }
            _ => {
                if class == "group" && n.kind == "frame" {
                    export_sketch_layout_grids(n, &mut layer, &mut lossy);
                }
            }
        }
        // P1-8: auto-layout stacks. Sketch 2025 expresses them as a
        // FlexGroupLayout groupLayout + four padding fields on the group
        // (fig2sketch converter/layout.py, mapping table verified above).
        if let Some(l) = &n.layout
            && matches!(
                l.mode,
                crate::layout::Flow::Horizontal | crate::layout::Flow::Vertical
            )
            && matches!(
                class,
                "group" | "artboard" | "symbolMaster" | "shapeGroup" | "canvasFrame"
            )
        {
            let justify = flex_justify(l.justify, &mut lossy);
            let align = flex_align(l.align, l.wrap, &mut lossy);
            let mut group = json!({
                "_class": "MSImmutableFlexGroupLayout",
                "flexDirection": if l.mode == crate::layout::Flow::Vertical { 1 } else { 0 },
                "justifyContent": justify, "alignItems": align,
                "allGuttersGap": l.gap, "crossAxisGutterGap": l.line_gap, "wrappingEnabled": l.wrap
            });
            if l.wrap || l.sketch_wrap_alignment.is_some() {
                // FIG wrapped stacks without a separate line alignment use
                // the signed cross-axis setting for the whole block too.
                use crate::layout::Align;
                let inherited = match l.align {
                    Align::UnsafeCenter | Align::UnsafeEnd => l.align,
                    _ => Align::Start,
                };
                let alignment = l
                    .align_content
                    .or(l.sketch_wrap_alignment)
                    .unwrap_or(inherited);
                group["alignContent"] = json!(flex_justify(alignment, &mut lossy));
            }
            if l.borders_affect_layout {
                group["bordersAffectLayout"] = json!(true);
                group["version"] = json!(1);
            }
            // In a post-Athens archive every Frame needs groupBehavior=1.
            // A forward stack must then declare the order explicitly.
            let order = l
                .stacking_order
                .or_else(|| (!l.reverse_flow).then_some(crate::layout::StackingOrder::LastOnTop));
            if let Some(order) = order {
                group["stackingOrder"] =
                    json!(u8::from(order == crate::layout::StackingOrder::LastOnTop));
                group["version"] = json!(1);
            }
            layer.insert("groupLayout".into(), group);
            layer.insert("topPadding".into(), json!(l.padding[0]));
            layer.insert("rightPadding".into(), json!(l.padding[1]));
            layer.insert("bottomPadding".into(), json!(l.padding[2]));
            layer.insert("leftPadding".into(), json!(l.padding[3]));
            if l.reverses_flow() || l.stacking_order.is_some() {
                layer.insert(
                    "groupBehavior".into(),
                    json!(u8::from(class == "artboard" || class == "canvasFrame")),
                );
            }
            // Sketch 2026.4.2 paddingSelection: 0 = uniform (all 4 equal),
            // 1 = paired (top==bottom & left==right), 2 = individual (#4615).
            layer.insert(
                "paddingSelection".into(),
                json!(if (l.padding[0] - l.padding[2]).abs() > 1e-9
                    || (l.padding[3] - l.padding[1]).abs() > 1e-9
                {
                    2
                } else if (l.padding[0] - l.padding[3]).abs() > 1e-9 {
                    1
                } else {
                    0
                }),
            );
        } else if n
            .layout
            .as_ref()
            .is_none_or(|l| l.mode == crate::layout::Flow::None)
            && let Some(mut payload) = sketch_binding(doc, n, "sketchInferredGroupLayout")
                .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        {
            // Older FD bindings stored absent sizes as JSON null, which Sketch's
            // native inferred-layout reader rejects. Keep all actual size values.
            if let Some(fields) = payload.as_object_mut() {
                fields.retain(|key, value| {
                    !matches!(key.as_str(), "minSize" | "maxSize") || !value.is_null()
                });
            }
            layer.insert("groupLayout".into(), payload);
        } else if let Some(l) = &n.layout
            && !matches!(l.mode, crate::layout::Flow::None)
        {
            note_lossy(&mut lossy, "stack-grid-layout-omitted");
        }
        // A Ghent layer supports one native navigation reaction plus independent
        // visibility triggers. Emit an authoritative userInfo copy only for
        // semantics this native projection cannot represent. Otherwise a stale
        // private copy would mask subsequent edits made in Sketch itself.
        if let Some(events) = doc.prototype.as_ref().and_then(|p| p.interactions.get(id)) {
            let mut visibility = None;
            let mut triggers = 0;
            let mut modeled = 0;
            for event in events {
                if event.condition.is_some()
                    || event.delay_ms != 0
                    || event.end_actions.is_some()
                    || event.actions.len() != 1
                {
                    continue;
                }
                let action = &event.actions[0];
                if action.kind != "set-visibility" || action.target.as_deref() != Some(id) {
                    continue;
                }
                let (mode, bit) = match (
                    action.value.as_ref().and_then(Value::as_str),
                    event.trigger.as_str(),
                ) {
                    (Some("show"), "while-hovering") => (1, 2),
                    (Some("show"), "while-pressing") => (1, 4),
                    (Some("hide"), "while-hovering") => (2, 2),
                    (Some("hide"), "while-pressing") => (2, 4),
                    (Some("toggle"), "click") => (4, 1),
                    _ => continue,
                };
                if visibility.is_some_and(|v| v != mode) {
                    visibility = None;
                    modeled = 0;
                    break;
                }
                visibility = Some(mode);
                let plain = crate::prototype::Action {
                    kind: "set-visibility".into(),
                    target: action.target.clone(),
                    value: action.value.clone(),
                    ..Default::default()
                };
                if triggers & bit == 0 && event.key.is_none() && action == &plain {
                    modeled += 1;
                }
                triggers |= bit;
            }
            if let Some(mode) = visibility {
                layer.insert("hasCustomPrototypeVisibility".into(), json!(true));
                layer.insert("prototypeVisibility".into(), json!(mode));
                layer.insert("prototypeVisibilityTrigger".into(), json!(triggers));
            }
            let auto = |a: &crate::prototype::Action| {
                a.kind == "navigate"
                    && a.target.as_deref() == Some(id)
                    && a.value.as_ref().and_then(Value::as_str) == Some("sketch-auto-link-right")
            };
            if let Some(first) = events.iter().find(|e| {
                e.condition.is_none()
                    && matches!(e.trigger.as_str(), "click" | "hover" | "mouse-down")
                    && e.actions
                        .iter()
                        .any(|a| matches!(a.kind.as_str(), "back" | "navigate" | "overlay"))
            }) && let Some(action) = first.actions.iter().find(|a| {
                auto(a)
                    || a.kind == "back"
                    || (matches!(a.kind.as_str(), "navigate" | "overlay")
                        && a.target
                            .as_ref()
                            .is_some_and(|t| doc.nodes.get(t).is_some_and(|n| n.kind == "frame")))
            }) {
                let mut flow = Map::new();
                flow.insert("_class".into(), json!("MSImmutableFlowConnection"));
                flow.insert(
                    "destinationArtboardID".into(),
                    json!(if auto(action) {
                        Some("automatic".into())
                    } else if action.kind == "back" {
                        Some("back".into())
                    } else {
                        action.target.as_deref().map(sketch_id)
                    }),
                );
                flow.insert(
                    "transition".into(),
                    json!({"_class": "MSTransition",
                           "duration": action.duration_ms as f64 / 1000.}),
                );
                flow.insert("interactionAction".into(), json!(1));
                flow.insert(
                    "interactionTrigger".into(),
                    json!(match first.trigger.as_str() {
                        "hover" => 2,
                        "mouse-down" => 4,
                        _ => 1,
                    }),
                );
                flow.insert("duration".into(), json!(action.duration_ms as f64 / 1000.));
                let timing = match action.easing_curve.as_deref() {
                    Some("linear") => Some(0),
                    Some("ease-in") => Some(1),
                    Some("ease-out") => Some(2),
                    Some("ease-in-out") => Some(3),
                    Some("cubic-bezier(0.36, 0, 0.66, -0.56)") => Some(4),
                    Some("cubic-bezier(0.34, 1.56, 0.64, 1)") => Some(5),
                    Some("cubic-bezier(0.68, -0.6, 0.32, 1.6)") => Some(6),
                    _ => None,
                };
                if let Some(code) = timing {
                    flow.insert("animationTiming".into(), json!(code));
                }
                flow.insert(
                    "animationType".into(),
                    json!(match action.transition_style.as_deref() {
                        Some("slide-right") => 0,
                        Some("slide-left") => 1,
                        Some("slide-bottom") => 2,
                        Some("slide-top") => 3,
                        Some("dissolve") => 4,
                        None if action.kind == "navigate"
                            && action.transition_should_smart_animate != Some(false) =>
                            5,
                        _ => -1,
                    }),
                );
                // Native flow has one preserve flag; the source action resets
                // when `transitionResetScrollPosition` is true even if
                // `transitionPreserveScroll` is also set. Mirror the effective
                // playback behavior, not just the preserve hint.
                let preserve_scroll = action.transition_preserve_scroll == Some(true)
                    && action.transition_reset_scroll_position != Some(true);
                if action.transition_preserve_scroll.is_some()
                    || action.transition_reset_scroll_position.is_some()
                {
                    flow.insert("maintainScrollPosition".into(), json!(preserve_scroll));
                }
                if action.kind == "overlay" {
                    // Legacy explicit overlay actions may only carry a marker.
                    flow.insert(
                        "overlaySettings".into(),
                        json!({"_class": "MSImmutableFlowOverlaySettings"}),
                    );
                }
                if action.kind != "back"
                    && let Some(raw) = sketch_binding(doc, n, "sketchFlowOverlay")
                    && let Ok(options) = serde_json::from_str::<Value>(raw)
                {
                    if sketch_overlay_placement(&options["settings"]) {
                        flow.insert("overlaySettings".into(), options["settings"].clone());
                    }
                    flow.insert(
                        "shouldCloseExistingOverlays".into(),
                        json!(options["closeExisting"] == true),
                    );
                    if first.trigger == "click" && options["toggle"] == true {
                        flow.insert("interactionAction".into(), json!(2));
                    }
                }
                layer.insert("flow".into(), Value::Object(flow));
                let plain = crate::prototype::Action {
                    kind: action.kind.clone(),
                    target: action.target.clone(),
                    value: if auto(action) {
                        action.value.clone()
                    } else {
                        None
                    },
                    transition_style: action.transition_style.clone(),
                    transition_preserve_scroll: action.transition_preserve_scroll,
                    duration_ms: action.duration_ms,
                    easing_curve: action.easing_curve.clone(),
                    ..Default::default()
                };
                if first.actions.len() == 1
                    && first.delay_ms == 0
                    && first.key.is_none()
                    && first.end_actions.is_none()
                    && action == &plain
                    && (action.easing_curve.is_none() || timing.is_some())
                    && (action.kind != "back"
                        || action.transition_style.is_some() && action.target.is_none())
                {
                    modeled += 1;
                }
                if action.easing_curve.is_some() && timing.is_none() {
                    note_lossy(&mut lossy, "flow-easing-curve-not-in-sketch-flow");
                }
                if action.overlay_position.is_some() {
                    note_lossy(&mut lossy, "flow-overlay-position-not-serialized");
                }
            }
            if modeled != events.len() {
                note_lossy(&mut lossy, "prototype-interactions-in-userInfo");
                pending_user_prototype = Some(serde_json::to_value(events).unwrap_or(Value::Null));
            }
        }
        // A native symbol record cannot recreate separately authored slot
        // content from its master and overrides. A userInfo ID alone is not
        // the slot subtree, even when every assigned layer has a rigid pose.
        if descendants
            && n.instance
                .as_ref()
                .is_some_and(|instance| !instance.slot_contents.is_empty())
        {
            return Err(Error::Unsupported(format!(
                "Sketch export cannot preserve assigned component slots on instance `{}`; save the native FD document",
                n.id
            )));
        }
        // Sketch reconstructs a symbol instance's layers from its master and
        // overrides, including the scale used to display a resized instance.
        let has_instance = n
            .instance
            .as_ref()
            .is_some_and(|instance| instance.slot_contents.is_empty());
        let mut children: Vec<Value> = n
            .children
            .iter()
            .filter(|_| descendants && !responsive_sketch_instance && !has_instance)
            .map(|c| export_layer_with_parent(doc, c, world, images, true))
            .collect::<Result<Vec<_>>>()?;
        if let Some(contours) = contour_split.as_ref() {
            let corner_radii: Vec<f64> = n
                .bindings
                .get("sketchPointCornerRadii")
                .and_then(|raw| serde_json::from_str(raw).ok())
                .unwrap_or_default();
            let mut emitted = Vec::with_capacity(contours.len());
            for (index, contour) in contours.iter().enumerate() {
                let part_id = sketch_id(&format!("{id}/sketch-contour-{}", index + 1));
                let mut part = crate::facet::sample_node(&part_id, "vector");
                part.name = format!("{} contour {}", n.name, index + 1);
                part.width = n.width;
                part.height = n.height;
                part.smoothing = n.smoothing;
                part.network = Some(contour.network.clone().into());
                if !corner_radii.is_empty() {
                    let radii: Vec<f64> = contour
                        .source_vertices
                        .iter()
                        .map(|&source| corner_radii.get(source).copied().unwrap_or(0.))
                        .collect();
                    if radii.iter().any(|radius| *radius != 0.) {
                        part.bindings.insert(
                            "sketchPointCornerRadii".into(),
                            serde_json::to_string(&radii).unwrap_or_default(),
                        );
                    }
                }
                emitted.push(export_prepared_layer(
                    doc,
                    &part_id,
                    Some(part),
                    Transform::default(),
                    images,
                    false,
                )?);
            }
            children = emitted;
        }
        if class == "shapeGroup"
            && let Some(operation) = n.boolean_operation
        {
            if let Some(rule) = operation.compound_rule() {
                if let Some(style) = layer.get_mut("style") {
                    style["windingRule"] = json!(if rule == "nonzero" { 0 } else { 1 });
                }
            }
            let source = n
                .bindings
                .get("sketchSourceShapeGroup")
                .and_then(|raw| serde_json::from_str::<Value>(raw).ok());
            let unchanged = source.as_ref().is_some_and(|source| {
                serde_json::from_value::<Vec<String>>(source["children"].clone())
                    .ok()
                    .as_ref()
                    == Some(&n.children)
                    && n.bindings
                        .get("sketchShapeGroupMappedOperation")
                        .and_then(|raw| serde_json::from_str::<crate::boolean::Operation>(raw).ok())
                        == Some(operation)
            });
            if unchanged {
                let source = source.as_ref().unwrap();
                // Old FDs already modelled 2 and 3 with reversed meanings.
                // Encode what the editable FD shows, including mixed sequences.
                let encode = |value: &Value| match (
                    source["nativeBooleanCodes"].as_bool() == Some(true),
                    value.as_i64(),
                ) {
                    (false, Some(2)) => json!(3),
                    (false, Some(3)) => json!(2),
                    _ => value.clone(),
                };
                layer.insert(
                    "booleanOperation".into(),
                    encode(&source["parentOperation"]),
                );
                for (index, child) in children.iter_mut().enumerate() {
                    child["booleanOperation"] = encode(&source["operations"][index]);
                }
            } else {
                for child in children.iter_mut().skip(1) {
                    child["booleanOperation"] = json!(boolean_code(operation));
                }
            }
        }
        if layer
            .get("groupLayout")
            .and_then(|layout| layout.get("stackingOrder"))
            .and_then(Value::as_u64)
            == Some(1)
        {
            children.reverse();
        }
        if class == "group" && (n.kind == "section" || n.component_set) {
            sections::export(doc, n, &mut layer, &mut children)?;
        }
        if !children.is_empty() {
            if class == "group"
                && n.kind == "group"
                && n.clip
                && !n.graphic
                && !n.component_set
                && !layer.contains_key("clippingBehavior")
            {
                // A native ordinary group cannot carry editable clip-contents.
                // Keep the layer intact and report the loss through userInfo.
                note_lossy(&mut lossy, "group-clip-not-expressible-in-sketch");
            }
            layer.insert("layers".into(), Value::Array(children));
        } else if class == "shapeGroup" {
            layer.insert("layers".into(), json!([]));
        }
        let mut outline_mask_info = None;
        if n.mask && n.mask_type.as_deref() == Some("outline") {
            let fill_vis: Vec<bool> = n.fills.iter().map(|p| p.visible).collect();
            let stroke_vis: Vec<bool> = n.strokes.iter().map(|s| s.visible).collect();
            let had_visible = fill_vis.iter().any(|v| *v) || stroke_vis.iter().any(|v| *v);
            if had_visible {
                note_lossy(&mut lossy, "outline-mask-paint-disabled-for-native-sketch");
            }
            if let Some(style_obj) = layer.get_mut("style").and_then(Value::as_object_mut) {
                for key in ["fills", "borders"] {
                    if let Some(parts) = style_obj.get_mut(key).and_then(Value::as_array_mut) {
                        for part in parts {
                            if let Some(map) = part.as_object_mut() {
                                map.insert("isEnabled".into(), json!(false));
                            }
                        }
                    }
                }
            }
            outline_mask_info = Some(json!({"fills": fill_vis, "strokes": stroke_vis}));
        }
        if n.mask {
            layer.insert("hasClippingMask".into(), json!(true));
            match n.mask_type.as_deref() {
                Some("shape" | "outline") => {
                    layer.insert("clippingMaskMode".into(), json!(0));
                }
                Some("alpha") => {
                    layer.insert("clippingMaskMode".into(), json!(1));
                }
                Some("luminance") => {
                    return Err(Error::Unsupported(
                        "Sketch export cannot preserve Luminance masks; save native FD/FIG to retain editability, or export PNG/SVG/PDF for visual output".into(),
                    ));
                }
                _ => {}
            }
        }
        // Kernel-native payloads that Sketch cannot express travel through
        // our userInfo namespace: the component definition (variants and
        // properties) survives symbol round-trips this way.
        let mut user_info = Map::new();
        user_info.insert("originalId".into(), json!(id));
        if let Some(saved) = outline_mask_info {
            user_info.insert("outlineMask".into(), saved);
        }
        if responsive_sketch_instance {
            user_info.insert("responsiveSymbolInstance".into(), json!(true));
        }
        if n.sketch_layer_style_overridden {
            user_info.insert("sketchLayerStyleOverridden".into(), json!(true));
        }
        // Admission scales shapePath points only when this marker is set.
        // Native Sketch ignores the namespace; the coordinates themselves are
        // already frame-normalized strings.
        if class == "shapePath" {
            user_info.insert("geometryUnits".into(), json!("normalized"));
        }
        if let Some(l) = &n.layout {
            use crate::layout::Align::{Center, End, UnsafeCenter, UnsafeEnd};
            let sketch_stack = is_sketch_stack(doc, n);
            let linked_wrap = l.wrap
                && l.align_content.is_none()
                && l.sketch_wrap_alignment.is_none()
                && matches!(l.align, UnsafeCenter | UnsafeEnd);
            // Record a stackAlignment receipt for Figma-origin stacks so
            // Figma-specific distribution/safe-clamping/AABB rules round-trip
            // cleanly through .sketch, and for wrapped Sketch stacks whose
            // lines share alignItems. Plain unwrapped Sketch stacks emit no
            // synthetic hint because Sketch 2026.4.2 native codes are exact.
            let needs_hint = !sketch_stack
                || linked_wrap
                || matches!(l.justify, Center | End)
                || matches!(l.align, Center | End);
            if needs_hint {
                let mut saved = json!({"align":l.align,"justify":l.justify});
                if !sketch_stack {
                    saved["figmaStack"] = json!(true);
                }
                if linked_wrap {
                    saved["linkedLines"] = json!(true);
                }
                user_info.insert("stackAlignment".into(), saved);
            }
        }
        let portable_zoom = n.effects.iter().any(|effect| effect.zoom_blur.is_some())
            && !crate::zoom_blur::sketch_sampling(doc, n);
        if portable_zoom || n.effects.iter().any(effect_needs_legacy_model) {
            let mut receipt =
                json!({"native":native_effect_projection(&layer["style"]),"effects":n.effects});
            if portable_zoom {
                receipt["portableZoom"] = json!(true);
            }
            user_info.insert("legacyEffectModel".into(), receipt);
        }

        if n.kind == "text" {
            if !preserved_source_faces.is_empty() {
                user_info.insert(
                    "preservedSourceFaces".into(),
                    Value::Object(preserved_source_faces),
                );
            }
            let mut model = json!({"native":native_text_projection(&Value::Object(layer.clone())),"style":n.text_style,"runs":n.text_runs,"fontSize":n.font_size});
            if sketch_binding(doc, n, crate::fig::weight::KEY).is_some() {
                model["weightSlots"] = json!(crate::fig::weight::WeightSlots::read(doc, n));
            }
            user_info.insert("textModel".into(), model);
            let behaviour = sketch_text_behaviour(n);
            let wrap = n.text_style.as_ref().is_some_and(|s| s.wrap);
            if wrap != (behaviour != 0) {
                user_info.insert(
                    "textWrap".into(),
                    json!({"textBehaviour": behaviour, "text": n.text, "wrap": wrap}),
                );
            }
        }
        if let Some(key) = &n.component_key {
            user_info.insert("componentKey".into(), json!(key));
        }
        if n.component_set {
            user_info.insert("componentSet".into(), json!(true));
        }
        if let Some(c) = &n.component {
            user_info.insert(
                "component".into(),
                serde_json::to_value(c).unwrap_or(Value::Null),
            );
        }
        if let Some(instance) = &n.instance {
            let mut exported_instance = (**instance).clone();
            let mut materialized_geometry = false;
            if n.children.iter().any(|id| {
                doc.nodes
                    .get(id)
                    .is_some_and(|child| child.instance_origin.is_none())
            }) {
                let derived = derive_materialized_instance_overrides(
                    doc,
                    n,
                    &instance.component_id,
                    &instance.overrides,
                );
                if !derived.is_empty() {
                    for (path, fields) in derived {
                        let entry = exported_instance.overrides.entry(path).or_default();
                        for (field, value) in fields {
                            entry.entry(field).or_insert(value);
                        }
                    }
                    materialized_geometry = true;
                }
            }
            let mut instance_val = serde_json::to_value(&exported_instance).unwrap_or(Value::Null);
            if doc
                .nodes
                .get(&instance.component_id)
                .and_then(|master| sketch_binding(doc, master, "sketchInstalledWireID"))
                .is_some()
            {
                instance_val["componentId"] =
                    json!(exported_symbol_id(doc, &instance.component_id));
            }
            externalize_userinfo_data_images(&mut instance_val, images);
            if materialized_geometry {
                user_info.insert("materializedInstanceGeometry".into(), json!(true));
            }
            user_info.insert("instance".into(), instance_val);
            if let Some(raw_stale) = n.bindings.get("sketchStaleOverrides")
                && let Ok(mut stale_val) = serde_json::from_str::<Value>(raw_stale)
            {
                externalize_userinfo_data_images(&mut stale_val, images);
                // An explicit replacement wins over a dormant swap in both
                // native and private payloads, including subsequent reopens.
                if let Some(entries) = stale_val.as_array_mut() {
                    entries.retain(|entry| {
                        entry["missingLocalSwap"] != true
                            || layer
                                .get("overrideValues")
                                .and_then(Value::as_array)
                                .is_some_and(|values| {
                                    values.iter().any(|v| {
                                        v["overrideName"] == entry["overrideName"]
                                            && v["value"] == entry["value"]
                                    })
                                })
                    });
                }
                user_info.insert("staleOverrides".into(), stale_val);
            }
        }
        if let Some(inst) = &n.instance
            && !inst.property_values.is_empty()
        {
            user_info.insert(
                "instanceProperties".into(),
                serde_json::to_value(&inst.property_values).unwrap_or(Value::Null),
            );
        }
        // Sketch symbol instances get their grids from the master. The
        // editor's resolved frame also carries a grid, which the Sketch
        // instance cannot own. The master preserves the original appearance.
        if let Some(grid) = &n.layout_grid
            && n.instance.is_none()
        {
            user_info.insert(
                "layoutGrid".into(),
                serde_json::to_value(grid).unwrap_or(Value::Null),
            );
        }
        if !n.layout_grids.is_empty() && n.instance.is_none() {
            user_info.insert("layoutGrids".into(), json!(&n.layout_grids));
        }
        if let Some(overflow) = n.prototype_overflow {
            use crate::prototype::Overflow;
            layer.insert(
                "prototypeScrolling".into(),
                json!(match overflow {
                    Overflow::None => 0,
                    Overflow::Horizontal => 1,
                    Overflow::Vertical => 2,
                    Overflow::Both => 3,
                }),
            );
            user_info.insert("prototypeOverflow".into(), json!(overflow));
        }
        if n.kind == "frame"
            && let Some(raw) = sketch_binding(doc, n, "sketchOverlay")
            && let Ok(overlay) = serde_json::from_str::<Value>(raw)
            && let Some(interaction @ 0..=2) = overlay["interaction"].as_i64()
        {
            layer.insert("presentationStyle".into(), json!(1));
            layer.insert("overlayBackgroundInteraction".into(), json!(interaction));
            let settings = if overlay["settings"]["_class"] == "MSImmutableFlowOverlaySettings" {
                overlay["settings"].clone()
            } else {
                json!({"_class":"MSImmutableFlowOverlaySettings","offset":"{0, 0}","overlayType":0,
                    "sourceAnchor":"{0.5, 0.5}","overlayAnchor":"{0.5, 0.5}"})
            };
            layer.insert("overlaySettings".into(), settings);
            if let Some(style) = layer.get_mut("style").and_then(Value::as_object_mut) {
                for (field, name) in [("fills", "fill"), ("blurs", "blur")] {
                    let part = &overlay["backdrop"][name];
                    if part["_class"] == name && part["layeringType"] == 2 {
                        if let Some(items) = style
                            .entry(field)
                            .or_insert_with(|| json!([]))
                            .as_array_mut()
                        {
                            items.push(part.clone());
                        }
                    }
                }
            }
        }
        if n.kind == "frame"
            && let Some(raw) = sketch_binding(doc, n, "sketchPrototypeViewport")
            && let Ok(viewport) = serde_json::from_str::<Value>(raw)
            && let (Some(w), Some(h)) = (viewport["width"].as_f64(), viewport["height"].as_f64())
            && (1. ..=100_000.).contains(&w)
            && (1. ..=100_000.).contains(&h)
        {
            layer.insert("prototypeScrollingArea".into(), json!(1));
            layer.insert("prototypeViewport".into(), json!({
                "_class":"MSImmutablePrototypeViewport","name":viewport["name"].as_str().unwrap_or("Custom"),
                "size":format!("{{{w}, {h}}}")
            }));
        }
        if let Some(raw) = sketch_binding(doc, n, crate::fig_prototype::FIG_OVERLAY_FRAME_SETTINGS)
            .filter(|raw| raw.len() <= 512)
            && let Ok(record) = serde_json::from_str(raw)
        {
            let fields = crate::fig_prototype::fig_overlay_frame_fields(&record);
            if !fields.is_empty() {
                user_info.insert(
                    crate::fig_prototype::FIG_OVERLAY_FRAME_SETTINGS.into(),
                    Value::Object(fields),
                );
            }
        }
        if let Some(events) = pending_user_prototype {
            user_info.insert("prototypeInteractions".into(), events);
        }
        if let Some(binding) = &n.sketch_data {
            user_info.insert(
                "sketchData".into(),
                serde_json::to_value(binding.as_ref()).map_err(|e| Error::Io(e.to_string()))?,
            );
        }
        if !lossy.is_empty() {
            user_info.insert("lossy".into(), json!(lossy));
        }
        let mut all_user_info = n
            .bindings
            .get("sketchPluginUserInfo")
            .and_then(|raw| serde_json::from_str::<Map<String, Value>>(raw).ok())
            .unwrap_or_default();
        all_user_info.insert(
            "com.futureox.design-kernel".into(),
            Value::Object(user_info),
        );
        layer.insert("userInfo".into(), Value::Object(all_user_info));
        if class == "hotspot" {
            // Additive restore of the stashed native layer (round 2 of the
            // limited hotspot mapping): only keys the generic exporter never
            // writes — the prototype flow payload and any other native fields
            // — so geometry and identity stay model-driven.
            if let Some(raw) = n
                .bindings
                .get("sketchRawLayer")
                .and_then(|s| serde_json::from_str::<Value>(s).ok())
                .and_then(|v| v.as_object().cloned())
            {
                for (key, value) in raw {
                    if key != "layers"
                        && (key != "flow" || !n.bindings.contains_key("sketchFlowModeled"))
                        && !layer.contains_key(&key)
                    {
                        layer.insert(key, value);
                    }
                }
            }
        }
        // P0-4: splice preserved adaptable colors / swatch references back
        // into their style/text/background slots and restore the
        // updatableColors recolor markers.
        adaptable_apply_layer(&mut layer, n);
        swatches::link_layer(doc, n, &mut layer);
        apply_sketch_layer_flags(&mut layer, n);
        if stroke_needs_model_receipt(&n.strokes)
            && let Some(style_val) = layer.get("style").cloned()
            && let Some(info) = layer
                .get_mut("userInfo")
                .and_then(|info| info.get_mut("com.futureox.design-kernel"))
                .and_then(Value::as_object_mut)
        {
            info.insert(
                "strokeModel".into(),
                stroke_model_receipt(&style_val, &n.strokes),
            );
        }
        // After swatches and adaptable colors, style.fills[0] is final.
        // Figma Desktop reads the artboard background fields, not this fill.
        if class == "artboard"
            && let Some(color) =
                super::sketch_styles::sketch_first_enabled_artboard_background(layer.get("style"))
        {
            layer.insert("hasBackgroundColor".into(), json!(true));
            layer.insert("backgroundColor".into(), color);
            if let Some(info) = layer
                .get_mut("userInfo")
                .and_then(|info| info.get_mut("com.futureox.design-kernel"))
                .and_then(Value::as_object_mut)
            {
                info.insert(SKETCH_FRAME_BACKGROUND_MIRROR.into(), json!(true));
            }
        }
        if images.archive_version >= 196 && class == "artboard" {
            layer.insert("groupBehavior".into(), json!(1));
        }
    }
    Ok(Value::Object(layer))
}

/// P0-4 container export: a shared style's preserved color payloads return
/// to their slots inside the archived style dict — raw adaptable color JSON
/// under `colors`, swatch references under `swatchID`, plus the
/// updatableColors recolor marker.
pub(super) fn adaptable_apply_shared_style(object: &mut Value, fidelity: &Value) {
    let Some(style) = object.get_mut("value") else {
        return;
    };
    if let Some(colors) = fidelity.get("colors").and_then(Value::as_object) {
        for (slot, raw) in colors {
            if let Some(target) = adaptable_slot_in_style(style, slot) {
                *target = raw.clone();
            }
        }
    }
    if let Some(swatches) = fidelity.get("swatchID").and_then(Value::as_object) {
        for (slot, id) in swatches {
            if let Some(target) = adaptable_slot_in_style(style, slot)
                && let Some(color) = target.as_object_mut()
            {
                color.insert("swatchID".into(), id.clone());
            }
        }
    }
    if let Some(updatable) = fidelity.get("updatableColors") {
        style["updatableColors"] = updatable.clone();
    }
}

/// P1-13 export: rebuild document.json foreignSymbols entries from the
/// local masters carrying `sketchForeignLibraryID`. The embedded copy is
/// re-exported from the live node (it may have been edited); everything
/// else — originalMaster, remoteToLocalIDMap, library flags — comes from
/// the raw entry kept at import.
pub(super) fn foreign_symbol_export(
    doc: &Document,
    images: &mut ExportedImages,
    covered: &BTreeSet<String>,
) -> Result<Vec<Value>> {
    let mut out = Vec::new();
    let roots: BTreeSet<_> = doc.pages.iter().flat_map(|p| &p.children).collect();
    for (id, node) in &doc.nodes {
        if covered.contains(id) {
            continue;
        }
        let Some(library_id) = sketch_binding(doc, node, "sketchForeignLibraryID") else {
            continue;
        };
        if !roots.contains(id) {
            return Err(Error::Unsupported("Refresh the local Sketch library to restore the complete external variant set before export".into()));
        }
        let mut entry = sketch_binding(doc, node, "sketchForeignSymbolRaw")
            .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
            .and_then(|v| v.as_object().cloned())
            .unwrap_or_default();
        entry.insert("_class".into(), json!("MSImmutableForeignSymbol"));
        if !entry.contains_key("do_objectID") {
            entry.insert(
                "do_objectID".into(),
                json!(sketch_id(&format!("{id}-foreign"))),
            );
        }
        entry.insert("libraryID".into(), json!(library_id));
        // Membership in roots was checked above. Avoid rebuilding the entire
        // parent index once per external symbol.
        let mut master = export_layer_with_parent(doc, id, Transform::default(), images, true)?;
        if let Value::Object(map) = &mut master {
            map.insert("_class".into(), json!("symbolMaster"));
            let symbol_id = exported_symbol_id(doc, id);
            map.insert("symbolID".into(), json!(symbol_id));
            map.entry("allowsOverrides").or_insert_with(|| json!(true));
            map.entry("overrideProperties").or_insert_with(|| json!([]));
            // An archived inventory uses native paths, whereas admitted
            // instance overrides have already been resolved to component keys.
            if let Some(properties) = map
                .get_mut("overrideProperties")
                .and_then(Value::as_array_mut)
            {
                for property in properties {
                    if let Some(name) = property.get("overrideName").and_then(Value::as_str)
                        && let Some((path, field)) = name.rsplit_once('_')
                        && let Ok(key) = native_override_path(doc, id, path)
                        && let Some(native) = exported_override_path(doc, id, &key, None)
                        && native != path
                    {
                        property["overrideName"] = json!(format!("{native}_{field}"));
                    }
                }
            }
        }
        if !entry.contains_key("originalMaster") {
            entry.insert("originalMaster".into(), master.clone());
        }
        entry.insert("symbolMaster".into(), master);
        if !entry.contains_key("remoteToLocalIDMap") {
            entry.insert("remoteToLocalIDMap".into(), json!({}));
        }
        if let Some(map) = entry
            .get_mut("remoteToLocalIDMap")
            .and_then(Value::as_object_mut)
        {
            for local in map.values_mut() {
                if let Some(n) = local.as_str().and_then(|id| doc.nodes.get(id)) {
                    *local = json!(exported_layer_id(doc, &n.id));
                }
            }
        }
        if !entry.contains_key("symbolPrivate") {
            entry.insert("symbolPrivate".into(), json!(false));
        }
        out.push(Value::Object(entry));
    }
    Ok(out)
}

/// Export the kernel document as a `.sketch` bundle Sketch can open.
/// Source-backed property commits use the same codec, excluding cold children.
#[cfg(not(target_arch = "wasm32"))]
pub fn export_sketch_layer_fields(doc: &Document, id: &str) -> Result<Value> {
    export_sketch_layer_fields_with_links(doc, id, None)
}

#[cfg(not(target_arch = "wasm32"))]
pub fn export_sketch_layer_fields_with_links(
    doc: &Document,
    id: &str,
    source_links: Option<&SketchImageLinks>,
) -> Result<Value> {
    let node = doc
        .nodes
        .get(id)
        .ok_or_else(|| Error::MissingPart("Source node".into()))?;
    if node.vector_brush.is_some() || node.repeat.is_some() || sketch_placement(node).is_none() {
        return Err(Error::Unsupported(
            "Sketch cannot preserve this edited geometry; keep the source draft".into(),
        ));
    }
    let settings = doc.color_management.unwrap_or_default();
    settings.validate().map_err(Error::InvalidDocument)?;
    if !matches!(
        settings.document_space,
        ColorSpace::Srgb | ColorSpace::DisplayP3
    ) {
        return Err(Error::Unsupported(
            "Sketch requires an explicit SDR profile conversion".into(),
        ));
    }
    let mut images = ExportedImages {
        source_links: source_links.cloned(),
        flow_homes: start_points::ids(doc),
        // Field diffs must not migrate an existing source archive.
        archive_version: 0,
        font_weight_axes: BTreeMap::new(),
        color_settings: doc.color_management,
        entries: Vec::new(),
        seen: Default::default(),
        uri_cache: HashMap::new(),
    };
    let parent = sketch_parent_transform(doc, id);
    export_layer_impl(doc, id, parent, &mut images, false)
}

/// Existing-source edits for which the current native Sketch codec has no
/// representation must fail before storage can acknowledge them. This is a
/// source-audited missing-codec guard, not a general roundtrip/format capability
/// oracle. Preserve ordinary paint/stroke/effect and new-subtree behavior until
/// their kind-specific semantic and identity contracts are separately proven.
#[cfg(not(target_arch = "wasm32"))]
pub fn export_sketch_layer_edit(
    before: &Document,
    after: &Document,
    id: &str,
) -> Result<(Value, Value)> {
    sketch_layer_edit(before, after, id, false, None)
}

#[cfg(not(target_arch = "wasm32"))]
pub fn export_sketch_layer_edit_with_links(
    before: &Document,
    after: &Document,
    id: &str,
    source_links: Option<&SketchImageLinks>,
) -> Result<(Value, Value)> {
    sketch_layer_edit(before, after, id, false, source_links)
}

#[cfg(not(target_arch = "wasm32"))]
pub(super) fn sketch_layer_edit(
    before: &Document,
    after: &Document,
    id: &str,
    whole_variant_set: bool,
    source_links: Option<&SketchImageLinks>,
) -> Result<(Value, Value)> {
    let old = before
        .nodes
        .get(id)
        .ok_or_else(|| Error::MissingPart("Existing source node".into()))?;
    let next = after
        .nodes
        .get(id)
        .ok_or_else(|| Error::MissingPart("Edited source node".into()))?;
    let image_state = |node: &Node| {
        node.fills
            .iter()
            .chain(node.strokes.iter().map(|s| &s.paint))
            .filter(|p| p.kind == "image")
            .map(|p| json!({"transform":p.transform,"adjust":p.adjust,"tile":p.tile}))
            .collect::<Vec<_>>()
    };
    let unsupported_image = image_state(old) != image_state(next)
        && next
            .fills
            .iter()
            .chain(next.strokes.iter().map(|s| &s.paint))
            .any(|p| {
                p.kind == "image"
                    && (p.transform.is_some_and(|t| t != Transform::default())
                        || p.adjust.is_some()
                        || p.tile.as_ref().is_some_and(|t| t.is_active())
                            && sketch_pattern_scale(
                                p,
                                p.image.as_deref().and_then(|uri| {
                                    source_links
                                        .and_then(|links| links.get(uri))
                                        .and_then(|(_, extent)| {
                                            (extent[0] > 0 && extent[1] > 0)
                                                .then(|| extent.map(f64::from))
                                        })
                                        .or_else(|| {
                                            data_uri_bytes(uri).and_then(|(_, b)| bitmap_extent(&b))
                                        })
                                }),
                            )
                            .is_none())
            });
    let unsupported = if unsupported_image {
        Some("imagePaint")
    } else if old.text_path != next.text_path {
        Some("textPath")
    } else if old.path_offset != next.path_offset {
        Some("pathOffset")
    } else if old.smoothing != next.smoothing
        && (sketch_smoothing_rejected(&next.kind, next.smoothing) || next.instance.is_some())
    {
        Some("smoothing")
    } else if old.clip != next.clip {
        // hasClippingMask maps Node.mask, not the distinct Node.clip property.
        Some("clip")
    } else if old.arc != next.arc && next.kind == "ellipse" {
        Some("arc")
    } else if old.corner_radius != next.corner_radius
        && matches!(next.kind.as_str(), "polygon" | "star")
    {
        // Rectangle cornerRadius point fields encode Node.radii, not the
        // polygon/star fillet property Node.corner_radius.
        Some("cornerRadius")
    } else if old.radii != next.radii
        && (matches!(next.kind.as_str(), "section" | "slice") || next.instance.is_some())
    {
        // Sections, slices and instances have no supported corner carrier.
        Some("radii")
    } else if !whole_variant_set
        && old.component.as_ref().map(|c| &c.variants)
            != next.component.as_ref().map(|c| &c.variants)
        && (old
            .component
            .as_ref()
            .is_some_and(|c| !c.variants.is_empty())
            || next
                .component
                .as_ref()
                .is_some_and(|c| !c.variants.is_empty()))
    {
        // A layer-only source patch cannot update the parent catalog and
        // the master's ID references atomically. Use full archive export.
        Some("variants")
    } else if old.mask_type != next.mask_type && next.mask_type.as_deref() == Some("luminance") {
        Some("maskType")
    } else if old.export_settings != next.export_settings {
        // Full archive round trips retain settings; source-edit admission is stricter.
        Some("exportSettings")
    } else {
        None
    };
    if let Some(field) = unsupported {
        // Fixed schema field names only: no arbitrary nested keys or source text.
        return Err(Error::Unsupported(format!(
            "Source field {field} is not supported by the Sketch save codec; keep the draft or save a native document"
        )));
    }
    Ok((
        export_sketch_layer_fields_with_links(before, id, source_links)?,
        export_sketch_layer_fields_with_links(after, id, source_links)?,
    ))
}

/// Admit the six source-proven omissions for a newly authored source layer.
/// The caller must first validate the document and check that this ID is new.
/// This is not a whole-model roundtrip oracle: transient paint identities and
/// unrelated dormant UI defaults remain on the existing compatibility path.
#[cfg(not(target_arch = "wasm32"))]
pub fn validate_sketch_new_layer_for_source_save(node: &Node) -> Result<()> {
    validate_sketch_new_source_layer(node, !node.export_settings.is_empty())
}

#[cfg(not(target_arch = "wasm32"))]
pub const SKETCH_EXPORT_PRESET_BINDINGS: [&str; 2] =
    ["sketchExportFormatFields", SKETCH_TRIM_EXPORT];

#[cfg(not(target_arch = "wasm32"))]
pub const SKETCH_COPIED_NODE_BINDINGS: [&str; 4] = [
    "sketchExportFormatFields",
    SKETCH_TRIM_EXPORT,
    "sketchSourceBitmap",
    "sketchSourceHotspot",
];

#[cfg(not(target_arch = "wasm32"))]
#[derive(Clone, Debug)]
pub struct SketchExportPreset {
    pub settings: Vec<crate::scene::ExportSetting>,
    pub bindings: [Option<String>; 2],
}

#[cfg(not(target_arch = "wasm32"))]
fn same_export_settings(
    a: &[crate::scene::ExportSetting],
    b: &[crate::scene::ExportSetting],
) -> bool {
    a.len() == b.len()
        && a.iter().zip(b.iter()).all(|(old, new)| {
            old.format == new.format
                && old.scale.to_bits() == new.scale.to_bits()
                && old.suffix == new.suffix
        })
}

#[cfg(not(target_arch = "wasm32"))]
pub fn sketch_export_presets(doc: &Document) -> Vec<SketchExportPreset> {
    let mut out = Vec::new();
    for node in doc.nodes.values() {
        let bindings = SKETCH_EXPORT_PRESET_BINDINGS
            .map(|key| sketch_binding(doc, node, key).map(str::to_owned));
        if node.export_settings.is_empty() && bindings.iter().all(Option::is_none) {
            continue;
        }
        if !out.iter().any(|existing: &SketchExportPreset| {
            same_export_settings(&existing.settings, &node.export_settings)
                && existing.bindings == bindings
        }) {
            out.push(SketchExportPreset {
                settings: node.export_settings.to_vec(),
                bindings,
            });
        }
    }
    out
}

/// A duplication can carry an existing export preset, including its retained
/// native format fields. The baseline is the host's selected source graph.
#[cfg(not(target_arch = "wasm32"))]
pub fn validate_sketch_new_layer_in_source(
    node: &Node,
    baseline: &Document,
    edited: &Document,
) -> Result<()> {
    validate_sketch_new_layer_in_source_with_presets(node, baseline, edited, &[])
}

#[cfg(not(target_arch = "wasm32"))]
pub fn validate_sketch_new_layer_in_source_with_presets(
    node: &Node,
    baseline: &Document,
    edited: &Document,
    retained: &[SketchExportPreset],
) -> Result<()> {
    let metadata = SKETCH_EXPORT_PRESET_BINDINGS.map(|key| sketch_binding(edited, node, key));
    let has_preset = !node.export_settings.is_empty() || metadata.iter().any(Option::is_some);
    let matches_baseline = baseline.nodes.values().any(|old| {
        same_export_settings(&old.export_settings, &node.export_settings)
            && SKETCH_EXPORT_PRESET_BINDINGS.map(|key| sketch_binding(baseline, old, key))
                == metadata
    });
    let matches_retained = retained.iter().any(|preset| {
        same_export_settings(&preset.settings, &node.export_settings)
            && [preset.bindings[0].as_deref(), preset.bindings[1].as_deref()] == metadata
    });
    let unsupported_preset = has_preset && !matches_baseline && !matches_retained;
    validate_sketch_new_source_layer(node, unsupported_preset)
}

#[cfg(not(target_arch = "wasm32"))]
fn validate_sketch_new_source_layer(node: &Node, unsupported_preset: bool) -> Result<()> {
    let unsupported = if sketch_smoothing_rejected(&node.kind, node.smoothing)
        || (node.instance.is_some() && node.smoothing != 0.)
    {
        // Preserve unrepresentable smoothing even with zero radii or no visible pixels.
        Some("smoothing")
    } else if node.clip {
        // New source-layer admission is intentionally stricter than full
        // archive export; the source mutation codec does not project clipping.
        Some("clip")
    } else if node.arc.is_some() && node.kind == "ellipse" {
        // Even an explicit full-circle arc is authored state, unlike None.
        Some("arc")
    } else if node.corner_radius != 0. && matches!(node.kind.as_str(), "polygon" | "star") {
        Some("cornerRadius")
    } else if node.radii.iter().any(|radius| *radius != 0.)
        && (matches!(node.kind.as_str(), "section" | "slice") || node.instance.is_some())
    {
        // Rectangles and Frames have native corner carriers.
        Some("radii")
    } else if node.text_path.is_some() {
        Some("textPath")
    } else if node.path_offset != 0. {
        Some("pathOffset")
    } else if node.mask_type.as_deref() == Some("luminance") {
        Some("maskType")
    } else if unsupported_preset {
        Some("exportSettings")
    } else {
        None
    };
    if let Some(field) = unsupported {
        // Match the existing-node guard's fixed, actionable error contract.
        return Err(Error::Unsupported(format!(
            "Source field {field} is not supported by the Sketch save codec; keep the draft or save a native document"
        )));
    }
    Ok(())
}

/// Opt-in affine baking for the compatibility exporter, mirroring sketch-hq
/// fig2sketch's `apply_transform`: a leaf vector node whose placement Sketch
/// cannot represent (any scale or shear) keeps its visual geometry by baking
/// the linear transform into the curve points and recomputing the frame from
/// the mapped unit box. This trades the editable transform for
/// convertibility; `export_sketch` keeps refusing such nodes. Non-vector
/// kinds, nodes with children, and singular matrices still take the default
/// refusal path so nothing is silently distorted. Returns the archive and the
/// number of baked nodes.

/// Approximate a parametric arc with cubic segments (standard k = 4/3·tan(Δ/4)),
/// used only by the opt-in `export_sketch_baked` pre-pass so arc-authored
/// leaves can become explicit vector geometry. The default exporter keeps
/// refusing parametric arcs instead of approximating silently.
pub(super) fn baked_arc_commands(
    center: [f64; 2],
    radius: [f64; 2],
    start: f64,
    sweep: f64,
) -> Vec<crate::path::Command> {
    let segments = ((sweep.abs() / std::f64::consts::FRAC_PI_2).ceil() as usize).clamp(1, 32);
    let delta = sweep / segments as f64;
    let k = (4. / 3.) * (delta / 4.).tan();
    let direction = delta.signum();
    let point = |angle: f64| {
        crate::math::Point::new(
            center[0] + angle.cos() * radius[0],
            center[1] + angle.sin() * radius[1],
        )
    };
    let tangent = |angle: f64| {
        crate::math::Point::new(
            -angle.sin() * radius[0] * direction,
            angle.cos() * radius[1] * direction,
        )
    };
    let mut commands = Vec::with_capacity(segments);
    for index in 0..segments {
        let a0 = start + delta * index as f64;
        let a1 = a0 + delta;
        let p0 = point(a0);
        let p3 = point(a1);
        let t0 = tangent(a0);
        let t1 = tangent(a1);
        commands.push(crate::path::Command::Cubic(
            crate::math::Point::new(p0.x + t0.x * k, p0.y + t0.y * k),
            crate::math::Point::new(p3.x - t1.x * k, p3.y - t1.y * k),
            p3,
        ));
    }
    commands
}

pub(super) fn baked_explicit_path(path: &crate::path::Path) -> crate::path::Path {
    let mut commands = Vec::with_capacity(path.commands.len() * 2);
    for command in &path.commands {
        match command {
            crate::path::Command::Arc {
                center,
                radius,
                start,
                sweep,
            } => commands.extend(baked_arc_commands(
                [center.x, center.y],
                [radius.x, radius.y],
                *start,
                *sweep,
            )),
            other => commands.push(other.clone()),
        }
    }
    crate::path::Path {
        commands,
        ..Default::default()
    }
}

pub fn export_sketch_baked(doc: &Document) -> Result<(Vec<u8>, usize)> {
    let source = boolean_worksets::source_view(doc)?;
    let mut doc: Document = source.as_ref().clone();
    let mut baked = 0usize;
    for node in doc.nodes.values_mut() {
        // Figma OUTLINE masks and Sketch outline masks (clippingMaskMode 0)
        // clip to the path the same way. The remap is exact only when the
        // mask shape itself paints nothing: Sketch renders a mask layer's own
        // style while Figma ignores it. Painted outline masks and luminance
        // masks keep the default refusal.
        if node.mask_type.as_deref() == Some("outline") {
            // Figma never renders an outline mask's own style; Sketch does.
            // Disabling the paints keeps both sides rendering identically
            // while the authored paint data survives as disabled entries.
            for paint in node.fills.iter_mut() {
                paint.visible = false;
            }
            for stroke in node.strokes.iter_mut() {
                stroke.visible = false;
            }
            node.mask_type = Some("shape".into());
            baked += 1;
        }
    }
    let roots: Vec<String> = doc
        .pages
        .iter()
        .flat_map(|page| page.children.iter().cloned())
        .collect();
    let mut visited = std::collections::BTreeSet::new();
    for root in roots {
        baked += baked_subtree(&mut doc.nodes, root.as_str(), None, &mut visited);
    }
    // The exporter's refusal walk covers every node, including ones detached
    // from the page tree; bake those forests as extra roots.
    loop {
        let orphan = doc.nodes.keys().find(|id| !visited.contains(*id)).cloned();
        let Some(orphan) = orphan else { break };
        baked += baked_subtree(&mut doc.nodes, orphan.as_str(), None, &mut visited);
    }
    let bytes = export_sketch(&doc)?;
    Ok((bytes, baked))
}

/// One node of the opt-in baked pre-pass. `pending` premultiplies the node's
/// transform with the un-applied linear part of an ancestor so world geometry
/// stays exact while containers become Sketch-representable:
/// - a shear-free placement (rotation ∘ scale) keeps its rotation, rescales
///   the box and propagates the pure scale to children;
/// - a sheared placement without its own box paints flattens to the mapped
///   axis-aligned bounds and propagates the full linear part;
/// - a sheared placement with visible fills/strokes keeps the default
///   refusal because Sketch cannot represent a sheared box losslessly;
/// - leaves bake the linear part into curve points exactly as before.
pub(super) fn baked_subtree(
    doc: &mut crate::scene::DocumentNodes,
    id: &str,
    pending: Option<crate::math::Transform>,
    visited: &mut std::collections::BTreeSet<String>,
) -> usize {
    if !visited.insert(id.to_owned()) {
        return 0;
    }
    let Some(node) = doc.get_mut(id) else {
        return 0;
    };
    if let Some(pending) = pending {
        node.transform = pending.concat(node.transform);
    }
    // Independent stroke topology collapses onto the fill outline (the
    // vector-network encoder walks stroke-preferred curves but compares the
    // fill); an empty stroke geometry with active stroke paints keeps
    // refusing instead of inventing a stroke.
    if let Some(geometry) = node.vector_geometry.as_ref()
        && geometry
            .stroke
            .as_ref()
            .is_some_and(|stroke| *stroke != geometry.fill)
    {
        let stroke_was_empty = geometry.stroke.as_ref().unwrap().is_empty();
        if !stroke_was_empty || node.strokes.is_empty() {
            let shared = std::sync::Arc::make_mut(node.vector_geometry.as_mut().unwrap());
            shared.stroke = None;
            let children: Vec<String> = node.children.clone();
            return 1 + children
                .into_iter()
                .map(|child| baked_subtree(doc, child.as_str(), None, visited))
                .sum::<usize>();
        } else {
            let children: Vec<String> = node.children.clone();
            return children
                .into_iter()
                .map(|child| baked_subtree(doc, child.as_str(), None, visited))
                .sum::<usize>();
        }
    }
    let children: Vec<String> = node.children.clone();
    let rigid = sketch_placement(node).is_some();
    let parametric = matches!(node.kind.as_str(), "ellipse" | "star" | "polygon")
        && (node.arc.is_some() || node.corner_radius != 0.);
    if !node.vector_geometry.is_none() || (!rigid && children.is_empty()) || parametric {
        // Parametric leaves and non-rigid leaves become explicit vector
        // geometry first (kappa arc approximation, exporter point math).
        if node.vector_geometry.is_none() && (children.is_empty() || parametric) {
            let corners = [
                crate::math::Point::new(0., 0.),
                crate::math::Point::new(node.width, 0.),
                crate::math::Point::new(node.width, node.height),
                crate::math::Point::new(0., node.height),
            ];
            let path = match node.kind.as_str() {
                "rect" | "rectangle"
                    if node.radii.iter().all(|r| (r - node.radii[0]).abs() < 1e-9)
                        && node.radii[0] > 0. =>
                {
                    crate::authoring_shapes::rounded_polygon(&corners, node.radii[0])
                }
                "rect" | "rectangle" => crate::path::Path {
                    commands: vec![
                        crate::path::Command::Move(corners[0]),
                        crate::path::Command::Line(corners[1]),
                        crate::path::Command::Line(corners[2]),
                        crate::path::Command::Line(corners[3]),
                        crate::path::Command::Close,
                    ],
                    ..Default::default()
                },
                "ellipse" => crate::authoring_shapes::rounded_ellipse_arc(
                    node.width,
                    node.height,
                    node.arc.unwrap_or(crate::scene::EllipseArc {
                        start_angle: 0.,
                        sweep_angle: std::f64::consts::TAU,
                        inner_radius: 0.,
                    }),
                    node.corner_radius,
                ),
                "star" | "polygon" => {
                    let count = node.points.clamp(3, 128) * if node.kind == "star" { 2 } else { 1 };
                    let star = node.kind == "star";
                    let ring: Vec<crate::math::Point> = (0..count)
                        .map(|i| {
                            let angle = i as f64 * std::f64::consts::TAU / count as f64
                                - std::f64::consts::FRAC_PI_2;
                            let radius = if star && i % 2 != 0 {
                                node.inner_radius
                            } else {
                                1.
                            };
                            crate::math::Point::new(
                                node.width / 2. + node.width / 2. * radius * angle.cos(),
                                node.height / 2. + node.height / 2. * radius * angle.sin(),
                            )
                        })
                        .collect();
                    if node.corner_radius > 0. {
                        crate::authoring_shapes::rounded_polygon(&ring, node.corner_radius)
                    } else {
                        crate::path::Path {
                            commands: std::iter::once(crate::path::Command::Move(ring[0]))
                                .chain(ring[1..].iter().map(|p| crate::path::Command::Line(*p)))
                                .chain(std::iter::once(crate::path::Command::Close))
                                .collect(),
                            ..Default::default()
                        }
                    }
                }
                _ => crate::path::Path::default(),
            };
            if let Ok(fill) = crate::vector_geometry::encode(&baked_explicit_path(&path)) {
                node.kind = "vector".into();
                node.vector_geometry = Some(std::sync::Arc::new(
                    crate::vector_geometry::VectorGeometry {
                        fill_rule: "nonzero".into(),
                        fill,
                        stroke: None,
                        corner_source: None,
                    },
                ));
            }
        }
    }
    if parametric {
        node.kind = "vector".into();
    }
    if rigid && !parametric {
        return children
            .into_iter()
            .map(|child| baked_subtree(doc, child.as_str(), None, visited))
            .sum::<usize>()
            + usize::from(pending.is_some());
    }
    let [a, b, c, d, x, y] = node.transform.0;
    let determinant = a * d - b * c;
    let recurse_plain = |doc: &mut crate::scene::DocumentNodes,
                         children: &[String],
                         visited: &mut std::collections::BTreeSet<String>| {
        children
            .iter()
            .map(|child| baked_subtree(doc, child, None, visited))
            .sum::<usize>()
    };
    if !determinant.is_finite() || determinant.abs() < 1e-12 {
        return recurse_plain(doc, &children, visited); // singular: keep the explicit refusal
    }
    let scale_x = (a * a + b * b).sqrt();
    let scale_y = (c * c + d * d).sqrt();
    let shear_free = (a * c + b * d).abs() < 1e-9 * (scale_x * scale_y).max(1.);
    let paints_box = node.fills.iter().any(|paint| paint.visible)
        || node.strokes.iter().any(|stroke| stroke.visible);
    if !children.is_empty() {
        if shear_free
            && scale_x.is_finite()
            && scale_y.is_finite()
            && scale_x > 1e-12
            && scale_y > 1e-12
        {
            // Keep the rotation on the container, rescale the box, and hand
            // the pure scale to the children: R∘S∘K = R∘(S∘K).
            let scale = crate::math::Transform([scale_x, 0., 0., scale_y, 0., 0.]);
            let rotation =
                crate::math::Transform([a / scale_x, b / scale_x, c / scale_y, d / scale_y, x, y]);
            if let Some(geometry) = node.vector_geometry.as_mut() {
                let shared = std::sync::Arc::make_mut(geometry);
                let sx = scale_x;
                let sy = scale_y;
                shared.scale(sx.max(1e-12), sy.max(1e-12));
            }
            node.transform = rotation;
            node.width *= scale_x;
            node.height *= scale_y;
            node.corner_radius = 0.;
            return 1 + children
                .into_iter()
                .map(|child| baked_subtree(doc, child.as_str(), Some(scale), visited))
                .sum::<usize>();
        }
        if paints_box {
            // A sheared box with its own paint cannot be represented
            // losslessly; keep the default refusal for this node.
            return recurse_plain(doc, &children, visited);
        }
    }
    // Flatten to the mapped axis-aligned bounds (leaf curves or a paint-free
    // container): every curve point is mapped exactly, the frame becomes the
    // mapped unit-box bounds, and children carry [L | -min].
    let corners = [
        (c * node.height, d * node.height),
        (a * node.width, c * node.width),
        (
            a * node.width + c * node.height,
            b * node.width + d * node.height,
        ),
        (0., 0.),
    ];
    let min_x = corners.iter().map(|p| p.0).fold(f64::INFINITY, f64::min);
    let min_y = corners.iter().map(|p| p.1).fold(f64::INFINITY, f64::min);
    let max_x = corners
        .iter()
        .map(|p| p.0)
        .fold(f64::NEG_INFINITY, f64::max);
    let max_y = corners
        .iter()
        .map(|p| p.1)
        .fold(f64::NEG_INFINITY, f64::max);
    let mut baked = usize::from(pending.is_some());
    if let Some(geometry) = node.vector_geometry.take() {
        let mut geometry = (*geometry).clone();
        let bake = |values: &mut [f64], offset: usize| {
            let (px, py) = (values[offset], values[offset + 1]);
            values[offset] = a * px + c * py - min_x;
            values[offset + 1] = b * px + d * py - min_y;
        };
        let mut fills = std::mem::take(&mut geometry.fill);
        baked_curves(&mut fills, &bake);
        geometry.fill = fills;
        if let Some(strokes) = geometry.stroke.as_mut() {
            let mut moved = std::mem::take(strokes);
            baked_curves(&mut moved, &bake);
            geometry.stroke = Some(moved);
        }
        node.vector_geometry = Some(std::sync::Arc::new(geometry));
        baked = 1;
    }
    node.transform = crate::math::Transform([1., 0., 0., 1., x + min_x, y + min_y]);
    node.width = max_x - min_x;
    node.height = max_y - min_y;
    node.corner_radius = 0.;
    if children.is_empty() {
        return baked.max(1);
    }
    let child_pending = crate::math::Transform([a, b, c, d, -min_x, -min_y]);
    baked
        + children
            .into_iter()
            .map(|child| baked_subtree(doc, child.as_str(), Some(child_pending), visited))
            .sum::<usize>()
}

pub(super) fn baked_curves(
    curves: &mut [crate::vector_geometry::Curve],
    bake: &impl Fn(&mut [f64], usize),
) {
    for curve in curves.iter_mut() {
        match curve {
            crate::vector_geometry::Curve::Move(p) | crate::vector_geometry::Curve::Line(p) => {
                bake(p, 0)
            }
            crate::vector_geometry::Curve::Quad(p) => {
                bake(p, 0);
                bake(p, 2);
            }
            crate::vector_geometry::Curve::Cubic(p) => {
                bake(p, 0);
                bake(p, 2);
                bake(p, 4);
            }
            crate::vector_geometry::Curve::Close => {}
        }
    }
}

pub(super) fn shared_style_model(shared: &crate::design_system::SharedStyle) -> Value {
    json!({"value": shared.value, "strokes": shared.strokes, "effects": shared.effects})
}

/// JSON equality that ignores number notation: the host's JSON.parse/
/// stringify round-trip rewrites `1.0` as `1`, while the stored model may
/// still carry the typed serializer's `1.0`. Compare numbers by value so an
/// unchanged shared style keeps its preserved adaptable/swatch payloads.
fn same_json_value(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => {
            x == y || ((x.is_f64() || y.is_f64()) && x.as_f64() == y.as_f64())
        }
        (Value::Array(x), Value::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y).all(|(x, y)| same_json_value(x, y))
        }
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len()
                && x.iter().all(|(key, value)| {
                    y.get(key)
                        .is_some_and(|other| same_json_value(value, other))
                })
        }
        _ => a == b,
    }
}

fn shared_style_model_matches(stored: &Value, shared: &crate::design_system::SharedStyle) -> bool {
    same_json_value(stored, &shared_style_model(shared))
}

/// Write an edited foreign layer style back into `foreignLayerStyles`.
/// Unchanged styles keep the imported container bytes. The instance override
/// remains a shared-style id, so the fill, stroke and effect stay one style.
pub(super) fn sync_foreign_paint_styles(
    document: &mut Value,
    doc: &Document,
    images: &mut ExportedImages,
) -> Result<()> {
    let Some(system) = doc.design_system.as_ref() else {
        return Ok(());
    };
    let Some(entries) = document
        .get_mut("foreignLayerStyles")
        .and_then(Value::as_array_mut)
    else {
        return Ok(());
    };
    for entry in entries {
        let Some(local_id) = entry
            .pointer("/localSharedStyle/do_objectID")
            .and_then(Value::as_str)
            .map(str::to_owned)
        else {
            continue;
        };
        let Some(shared) = system.styles.get(&local_id) else {
            continue;
        };
        if shared.kind != "paint" {
            continue;
        };
        let fidelity = system
            .sketch_containers
            .get("sharedStyleFidelity")
            .and_then(|styles| styles.get(&local_id));
        if let Some(value) = entry.pointer_mut("/localSharedStyle/value") {
            shared_corners::write(value, shared.sketch_corners.as_ref(), fidelity);
        }
        if fidelity
            .and_then(|style| style.get("model"))
            .is_some_and(|stored| shared_style_model_matches(stored, shared))
        {
            continue;
        };
        let mut paints = Vec::new();
        if let Some(values) = shared.value.as_array() {
            for value in values {
                let Ok(paint) = serde_json::from_value::<Paint>(value.clone()) else {
                    continue;
                };
                if let Some(part) = export_paint(&paint, images, [1., 1.])? {
                    paints.push(part);
                }
            }
        }
        let mut lossy = Vec::new();
        let SketchStyleParts {
            borders,
            shadows,
            inner_shadows,
            blur,
            border_options,
            ..
        } = export_style_parts(
            &shared.strokes,
            &shared.effects,
            &mut lossy,
            images,
            [1., 1.],
            false,
            Transform::default(),
        )?;
        if !lossy.is_empty() {
            return Err(Error::Unsupported(format!(
                "Sketch foreign layer style `{local_id}` edit cannot preserve {}; keep the original .sketch file",
                lossy.join(",")
            )));
        }
        let Some(value) = entry.pointer_mut("/localSharedStyle/value") else {
            continue;
        };
        if !value.is_object() {
            *value = json!({"_class": "style"});
        }
        value["fills"] = Value::Array(paints);
        value["borders"] = Value::Array(borders);
        value["shadows"] = Value::Array(shadows);
        value["innerShadows"] = Value::Array(inner_shadows);
        value["blur"] = blur;
        if let Some(limit) = border_options.get("miterLimit") {
            value["miterLimit"] = limit.clone();
        }
        value["borderOptions"] = border_options;
    }
    Ok(())
}

/// Export the kernel document as a `.sketch` bundle Sketch can open.
pub(super) fn foreign_shared_style_ids(
    system: &crate::design_system::DesignSystem,
) -> BTreeSet<String> {
    let mut ids = BTreeSet::new();
    for key in ["foreignLayerStyles", "foreignTextStyles"] {
        let Some(entries) = system.sketch_containers.get(key).and_then(Value::as_array) else {
            continue;
        };
        for entry in entries {
            let Some(wire) = entry
                .pointer("/localSharedStyle/do_objectID")
                .and_then(Value::as_str)
            else {
                continue;
            };
            ids.insert(wire.to_owned());
            if let Some(mapped) = system
                .sketch_containers
                .get("sharedStyleIds")
                .and_then(|ids| ids.get(wire))
                .and_then(Value::as_str)
            {
                ids.insert(mapped.to_owned());
            }
        }
    }
    ids
}

pub fn export_fig(doc: &Document) -> Result<Vec<u8>> {
    crate::fig::export_fig(doc).map_err(|e| Error::Unsupported(e.to_string()))
}

pub fn export_sketch(doc: &Document) -> Result<Vec<u8>> {
    encode_sketch(doc, None, None)
}

fn collect_sketch_export_lossy(layer: &Value, notes: &mut BTreeSet<String>) {
    if let Some(entries) = layer
        .pointer("/userInfo/com.futureox.design-kernel/lossy")
        .and_then(Value::as_array)
    {
        for note in entries.iter().filter_map(Value::as_str) {
            // Reserve one slot for the diamond conversion even on pages
            // with many different compatibility notes.
            if notes.len() < super::sketch_symbols::MAX_IMPORT_WARNINGS - 1
                || note == "fill-diamond->radial"
            {
                notes.insert(format!(
                    "Sketch: {}",
                    note.chars().take(160).collect::<String>()
                ));
            }
        }
    }
    if let Some(children) = layer.get("layers").and_then(Value::as_array) {
        for child in children {
            collect_sketch_export_lossy(child, notes);
        }
    }
}

/// Collect notices while the encoder owns the page tree. Reopening the
/// resulting ZIP here would inflate every asset and parse every page twice.
pub fn export_sketch_report(doc: &Document) -> Result<(Vec<u8>, Vec<String>)> {
    let mut notes = BTreeSet::new();
    let bytes = encode_sketch(doc, None, Some(&mut notes))?;
    Ok((bytes, notes.into_iter().collect()))
}

/// Encode the editable page into Sketch layer objects. An admitted link keeps
/// its original resource name. This returns layer objects only because the
/// owning archive transaction supplies the referenced bitmap members.
#[cfg(not(target_arch = "wasm32"))]
pub fn export_sketch_source_layers(doc: &Document, links: &SketchImageLinks) -> Result<Vec<Value>> {
    let bytes = encode_sketch(doc, Some(links.clone()), None)?;
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(bytes))
        .map_err(|error| Error::NotAZip(error.to_string()))?;
    let header: Value = serde_json::from_reader(
        archive
            .by_name("document.json")
            .map_err(|_| Error::MissingPart("document.json".into()))?,
    )
    .map_err(|error| Error::MalformedJson(error.to_string()))?;
    let reference = header
        .pointer("/pages/0/_ref")
        .and_then(Value::as_str)
        .ok_or_else(|| Error::MissingPart("working page reference".into()))?;
    let path = format!("{}.json", reference.trim_end_matches(".json"));
    let page: Value = serde_json::from_reader(
        archive
            .by_name(&path)
            .map_err(|_| Error::MissingPart("working page".into()))?,
    )
    .map_err(|error| Error::MalformedJson(error.to_string()))?;
    page.get("layers")
        .and_then(Value::as_array)
        .cloned()
        .ok_or_else(|| Error::MissingPart("working layers".into()))
}

fn collect_prototype_expr(e: &crate::prototype_logic::Expr, out: &mut BTreeSet<String>) {
    use crate::prototype_logic::Expr;
    match e {
        Expr::Literal { .. } => {}
        Expr::Variable { id } => {
            out.insert(id.clone());
        }
        Expr::Unary { arg, .. } => collect_prototype_expr(arg, out),
        Expr::Binary { left, right, .. } => {
            collect_prototype_expr(left, out);
            collect_prototype_expr(right, out);
        }
        Expr::Ternary {
            cond,
            then_expr,
            else_expr,
        } => {
            collect_prototype_expr(cond, out);
            collect_prototype_expr(then_expr, out);
            collect_prototype_expr(else_expr, out);
        }
    }
}

fn collect_prototype_action(
    a: &crate::prototype::Action,
    variables: &mut BTreeSet<String>,
    collections: &mut BTreeSet<String>,
) {
    if let Some(expression) = &a.expression {
        collect_prototype_expr(expression, variables);
    }
    for id in [
        a.target_variable.as_deref(),
        a.transition_duration_var.as_deref(),
        a.transition_easing_var.as_deref(),
    ]
    .into_iter()
    .flatten()
    {
        variables.insert(id.to_string());
    }
    let data_id = a
        .target_variable_data
        .as_ref()
        .and_then(|data| data.get("id"))
        .and_then(Value::as_str);
    if let Some(id) = data_id {
        variables.insert(id.to_string());
    }
    // `set-variable` also resolves its variable through the plain target slot.
    let slot_target = if a.kind == "set-variable" {
        a.target.as_deref()
    } else {
        None
    };
    if let Some(id) = slot_target {
        variables.insert(id.to_string());
    }
    // A variable-mode switch names its variable set instead of a variable;
    // `prototype::validate` resolves the collection in exactly this shape.
    let mode = a
        .target_variable_mode_id
        .as_deref()
        .or_else(|| a.target_variable_data.as_ref()?.get("modeId")?.as_str());
    if a.target_variable.is_none()
        && data_id.is_none()
        && slot_target.is_none()
        && a.value.is_none()
        && a.expression.is_none()
        && mode.is_some()
    {
        for id in [
            a.target_variable_set_id.as_deref(),
            a.target_variable_set_key.as_deref(),
        ]
        .into_iter()
        .flatten()
        {
            collections.insert(id.to_string());
        }
    }
    for list in [a.then_actions.as_ref(), a.else_actions.as_ref()] {
        if let Some(items) = list {
            for item in items {
                collect_prototype_action(item, variables, collections);
            }
        }
    }
}

/// A native colour swatch round-trips as a variable through `swatches::admit`.
/// Every other variable has no native Sketch home and must ride our own
/// document-level `userInfo` namespace.
fn natively_carried_variable(doc: &Document, id: &str) -> bool {
    let Some(system) = doc.design_system.as_ref() else {
        return false;
    };
    let native_swatch = system
        .sketch_containers
        .get(swatches::IDS)
        .and_then(Value::as_object)
        .is_some_and(|ids| ids.contains_key(id));
    native_swatch
        && system
            .variables
            .get(id)
            .is_some_and(|variable| variable.kind == "color")
}

/// The variables a prototype reference needs in the archive, with the
/// collections that define their modes. `Ok(None)` means the archive carries
/// nothing extra; an `Err` is a reference this archive cannot make
/// self-consistent, so the export refuses instead of writing a file this
/// editor cannot reopen.
fn prototype_variables_payload(doc: &Document) -> Result<Option<Value>> {
    let Some(proto) = doc.prototype.as_ref() else {
        return Ok(None);
    };
    let mut refs = BTreeSet::new();
    let mut set_refs = BTreeSet::new();
    for interactions in proto.interactions.values() {
        for interaction in interactions {
            if let Some(condition) = &interaction.condition {
                refs.insert(condition.variable.clone());
            }
            for action in &interaction.actions {
                collect_prototype_action(action, &mut refs, &mut set_refs);
            }
            if let Some(actions) = &interaction.end_actions {
                for action in actions {
                    collect_prototype_action(action, &mut refs, &mut set_refs);
                }
            }
        }
    }
    if refs.is_empty() && set_refs.is_empty() {
        return Ok(None);
    }
    let Some(system) = doc.design_system.as_ref() else {
        return Err(Error::Unsupported(
            "Sketch export cannot preserve a prototype variable reference; the document has no design system. Save the native FD or FIG document, or remove the variable reference before exporting".into(),
        ));
    };
    // An aliased value needs its target in the archive too. A natively carried
    // alias target is re-derived under a swatch-owned key on import, so the
    // alias could dangle; refuse rather than guess.
    let mut resolved: BTreeSet<String> = BTreeSet::new();
    let mut queue: Vec<String> = refs.iter().cloned().collect();
    while let Some(id) = queue.pop() {
        if !resolved.insert(id.clone()) {
            continue;
        }
        if resolved.len() > 4096 {
            return Err(Error::Unsupported(
                "Sketch export cannot preserve more than 4096 prototype-referenced variables"
                    .into(),
            ));
        }
        let Some(variable) = system.variables.get(&id) else {
            return Err(Error::Unsupported(format!(
                "Sketch export cannot preserve the prototype reference to variable `{id}`; the document has no such variable. Save the native FD or FIG document, or remove the variable reference before exporting"
            )));
        };
        for value in variable.values.values() {
            let Some(alias) = value.get("alias").and_then(Value::as_str) else {
                continue;
            };
            if natively_carried_variable(doc, alias) {
                return Err(Error::Unsupported(format!(
                    "Sketch export cannot preserve the prototype reference to variable `{id}`; its value aliases the native colour swatch variable `{alias}`, which a Sketch archive re-derives under a swatch-owned key. Save the native FD or FIG document, or resolve the alias before exporting"
                )));
            }
            queue.push(alias.to_string());
        }
    }
    let mut collections = Map::new();
    for id in &set_refs {
        let Some(collection) = system.collections.get(id) else {
            return Err(Error::Unsupported(format!(
                "Sketch export cannot preserve the prototype variable-mode reference to collection `{id}`; the document has no such collection. Save the native FD or FIG document, or remove the mode reference before exporting"
            )));
        };
        collections.insert(
            id.clone(),
            serde_json::to_value(collection).map_err(|e| Error::Io(e.to_string()))?,
        );
    }
    let mut variables = Map::new();
    for id in &resolved {
        if natively_carried_variable(doc, id) {
            continue;
        }
        let variable = &system.variables[id];
        if !collections.contains_key(&variable.collection) {
            let Some(collection) = system.collections.get(&variable.collection) else {
                return Err(Error::Unsupported(format!(
                    "Sketch export cannot preserve the prototype reference to variable `{id}`; its collection `{}` is missing. Save the native FD or FIG document, or repair the variable before exporting",
                    variable.collection
                )));
            };
            collections.insert(
                variable.collection.clone(),
                serde_json::to_value(collection).map_err(|e| Error::Io(e.to_string()))?,
            );
        }
        variables.insert(
            id.clone(),
            serde_json::to_value(variable).map_err(|e| Error::Io(e.to_string()))?,
        );
    }
    if collections.is_empty() && variables.is_empty() {
        return Ok(None);
    }
    Ok(Some(json!({
        "collections": Value::Object(collections),
        "variables": Value::Object(variables),
    })))
}

fn encode_sketch(
    doc: &Document,
    source_links: Option<SketchImageLinks>,
    mut notices: Option<&mut BTreeSet<String>>,
) -> Result<Vec<u8>> {
    if crate::spatial::has_spatial(doc) {
        return Err(Error::Unsupported(
            "Sketch export cannot preserve editable 3D effects".into(),
        ));
    }
    let mut source = boolean_worksets::source_view(doc)?;
    if source.has_raster_assets() {
        source
            .to_mut()
            .materialize_rasters()
            .map_err(Error::Unsupported)?;
    }
    if source.nodes.values().any(|node| node.text_path.is_some()) {
        return Err(Error::Unsupported(
            "Sketch export cannot preserve text on a path; save FD to retain editability or export PNG for visual output".into(),
        ));
    }
    if source.nodes.values().any(|n| n.auto_corners) {
        // Sketch's CLI paints the archived radius without a layout edit.
        // Project current container geometry without mutating the author.
        crate::layout::resolve_auto_corners(source.to_mut(), None);
    }
    let doc = source.as_ref();
    if let Some(node) = doc.nodes.values().find(|n| n.vector_brush.is_some()) {
        return Err(Error::Unsupported(format!(
            "Sketch cannot preserve editable vector brush on layer `{}`; preserve the native FD document or explicitly bake the brush before exporting",
            node.id
        )));
    }
    if doc
        .nodes
        .values()
        .any(|n| n.mask && n.mask_type.as_deref() == Some("luminance"))
    {
        return Err(Error::Unsupported(
            "Sketch export cannot preserve Luminance masks; save native FD/FIG to retain editability, or export PNG/SVG/PDF for visual output".into(),
        ));
    }
    if let Some(node) = doc.nodes.values().find(|n| n.repeat.is_some()) {
        return Err(Error::Unsupported(format!(
            "Sketch cannot preserve non-destructive repeated transforms on layer `{}`; save native FD/JSON to retain editability, or export PNG/SVG/PDF for visual output",
            node.id
        )));
    }
    // A Sketch archive has no connector layer and no endpoint-binding record,
    // so writing one would drop every editable connector and its bindings on
    // the next reopen. Refuse explicitly, exactly as the FIG path already does.
    if let Some(node) = doc.nodes.values().find(|n| n.connector.is_some()) {
        return Err(Error::Unsupported(format!(
            "Sketch export cannot preserve editable connector on layer `{}`; save native FD/FIG to retain the connectors and their endpoint bindings",
            node.id
        )));
    }
    // Sketch represents a variant set as a section. A section must sit directly
    // under a page or another section and cannot clip, so a component set that
    // clips, or that lives inside a frame, has no legal Sketch home. Writing
    // it anyway silently clears the clip and produces a section inside a frame.
    if doc.nodes.values().any(|n| n.component_set) {
        let mut parent_of: BTreeMap<&str, Option<&str>> = BTreeMap::new();
        for page in &doc.pages {
            for child in &page.children {
                parent_of.insert(child.as_str(), None);
            }
        }
        for (id, node) in &doc.nodes {
            for child in &node.children {
                parent_of.insert(child.as_str(), Some(id.as_str()));
            }
        }
        for node in doc.nodes.values().filter(|n| n.component_set) {
            if node.clip {
                return Err(Error::Unsupported(format!(
                    "Sketch export cannot preserve the clipping component set on layer `{}`; Sketch sections cannot clip. Save native FD/FIG to retain the container",
                    node.id
                )));
            }
            if let Some(Some(parent)) = parent_of.get(node.id.as_str())
                && !doc
                    .nodes
                    .get(*parent)
                    .is_some_and(|p| p.kind == "section" || p.component_set)
            {
                return Err(Error::Unsupported(format!(
                    "Sketch export cannot preserve component set on layer `{}`; a Sketch section must sit directly under a page or another section. Save native FD/FIG to retain the component set",
                    node.id
                )));
            }
        }
    }
    let settings = doc.color_management.unwrap_or_default();
    if !matches!(
        settings.document_space,
        ColorSpace::Srgb | ColorSpace::DisplayP3
    ) {
        return Err(Error::Unsupported(format!(
            "Sketch only supports sRGB or Display P3 document profiles, not {:?}; preserve the native file or explicitly convert an SDR copy",
            settings.document_space
        )));
    }
    settings.validate().map_err(Error::InvalidDocument)?;
    // A Sketch archive carries variables natively only as colour swatches.
    // Every other prototype-referenced variable is written into our own
    // document-level `userInfo` namespace so the archive stays self-consistent
    // and this editor can reopen it. An unresolvable reference still refuses.
    let prototype_variables = prototype_variables_payload(doc)?;
    // A symbol can omit generated display children. Authored placements,
    // including content assigned to a slot inside a symbol, keep their guard.
    for node in doc
        .nodes
        .values()
        .filter(|node| node.instance_origin.is_none())
    {
        required_sketch_placement(node)?;
    }
    // Tag modern controls with a matching archive version. Older versions
    // cause Sketch to migrate modern pins and Section layouts as artboards.
    let ghent = doc.requires_schema38()
        || doc.nodes.values().any(|n| {
            n.kind == "section"
                || n.component_set
                || n.graphic
                || n.layout.as_ref().is_some_and(|l| {
                    matches!(
                        l.mode,
                        crate::layout::Flow::Horizontal | crate::layout::Flow::Vertical
                    )
                })
                || n.kind == "frame" && (n.smoothing > 0. || n.radii.iter().any(|v| *v > 0.))
                || sketch_binding(doc, n, "sketchModernLayout").is_some()
                || sketch_binding(doc, n, "sketchOverlay").is_some()
                || sketch_binding(doc, n, SKETCH_FADE).is_some()
                || sketch_binding(doc, n, crate::sketch_round::RECEIPT) == Some("true")
                || sketch_binding(doc, n, SKETCH_FIXED_UNPINNED_AXES).is_some()
                || sketch_binding(doc, n, "sketchGhentInstanceFill") == Some("true")
        });
    let has_glass = doc
        .nodes
        .values()
        .any(|n| n.effects.iter().any(|e| e.glass.is_some()))
        || doc.design_system.as_ref().is_some_and(|s| {
            s.styles
                .values()
                .any(|style| style.effects.iter().any(|e| e.glass.is_some()))
        });
    let archive_version = if ghent {
        197
    } else if has_glass {
        196
    } else {
        160
    };
    let mut images = ExportedImages {
        source_links,
        flow_homes: start_points::ids(doc),
        archive_version,
        font_weight_axes: BTreeMap::new(),
        color_settings: doc.color_management,
        entries: Vec::new(),
        seen: Default::default(),
        uri_cache: HashMap::new(),
    };
    let mut page_refs = Vec::new();
    let mut pages_and_artboards = Map::new();
    let mut page_entries: Vec<(String, Vec<u8>)> = Vec::new();

    let (native_pages, current_index) = foreign_sets::export_pages(doc);
    for page in native_pages {
        let page_json = {
            let mut page_layer =
                export_layer_with_parent(doc, &page.id, Transform::default(), &mut images, true)?;
            if let Value::Object(map) = &mut page_layer {
                map.insert("_class".into(), json!("page"));
                map.insert("name".into(), json!(page.name));
                map.insert(
                    "layers".into(),
                    Value::Array(
                        page.children
                            .iter()
                            .filter(|id| {
                                doc.nodes.get(*id).is_none_or(|n| {
                                    sketch_binding(doc, n, "sketchForeignLibraryID").is_none()
                                })
                            })
                            .map(|id| {
                                export_layer_with_parent(
                                    doc,
                                    id,
                                    Transform::default(),
                                    &mut images,
                                    true,
                                )
                            })
                            .collect::<Result<Vec<_>>>()?,
                    ),
                );
                map.insert(
                    "userInfo".into(),
                    json!({"com.futureox.design-kernel":{"originalId":page.id}}),
                );
                crate::sketch::rulers::export(doc, &page.id, &page.guides, map);
                map.remove("frame");
                map.remove("style");
                overlay_sketch_page_metadata(doc, &page.id, map);
                export_sketch_page_color(doc, page, map)?;
            }
            page_layer
        };
        let mut artboard_map = Map::new();
        if let Some(layers) = page_json["layers"].as_array() {
            sections::index(layers, &mut artboard_map);
        }
        pages_and_artboards.insert(
            sketch_id(&page.id),
            json!({"name": page.name, "artboards": artboard_map}),
        );
        page_refs.push(json!({
            "_class": "MSJSONFileReference",
            "_ref_class": "MSImmutablePage",
            "_ref": format!("pages/{}", sketch_id(&page.id))
        }));
        if let Some(notes) = notices.as_deref_mut() {
            collect_sketch_export_lossy(&page_json, notes);
        }
        page_entries.push((
            format!("pages/{}.json", sketch_id(&page.id)),
            serde_json::to_vec(&page_json).map_err(|e| Error::Io(e.to_string()))?,
        ));
    }

    // P0-4: color space. Sketch document.json colorSpace: 0 unmanaged,
    // 1 sRGB, 2 P3 — the kernel color_management maps onto the same three
    // states. Unsupported target profiles have already failed at admission;
    // no linear/HDR document is silently relabelled as unmanaged.
    let sketch_srgb_tag = doc
        .design_system
        .as_ref()
        .and_then(|system| system.sketch_containers.get("sketchDocumentColorSpace"))
        .and_then(Value::as_i64)
        == Some(1);
    let color_space = match doc.color_management.as_ref().map(|c| c.document_space) {
        Some(crate::color::ColorSpace::DisplayP3) => 2,
        Some(crate::color::ColorSpace::Srgb) => 1,
        _ if sketch_srgb_tag => 1,
        _ => 0,
    };

    // P1-6: shared style containers (22 号字典 §6: document.json
    // layerStyles/layerTextStyles hold the definitions layers reference by
    // sharedStyleID). Kernel paint styles carry fills; text styles carry
    // the paragraph/font basics.
    let mut layer_styles = Vec::new();
    let mut layer_text_styles = Vec::new();
    if let Some(system) = &doc.design_system {
        let foreign_styles = foreign_shared_style_ids(system);
        for (style_id, shared) in &system.styles {
            if foreign_styles.contains(style_id) {
                continue;
            }
            let object = match shared.kind.as_str() {
                "paint" => {
                    let mut paints = Vec::new();
                    if let Some(values) = shared.value.as_array() {
                        for value in values {
                            if let Ok(paint) = serde_json::from_value::<Paint>(value.clone())
                                && let Some(part) = export_paint(&paint, &mut images, [1., 1.])?
                            {
                                paints.push(part);
                            }
                        }
                    }
                    // Full layer styles archive borders/shadows/blur next to
                    // their fills; the shared helper writes the same parts a
                    // layer with these strokes/effects would.
                    let mut style_lossy = Vec::new();
                    let SketchStyleParts {
                        borders,
                        shadows,
                        inner_shadows,
                        blur,
                        additional_blurs,
                        border_options,
                    } = export_style_parts(
                        &shared.strokes,
                        &shared.effects,
                        &mut style_lossy,
                        &mut images,
                        [1., 1.],
                        true,
                        Transform::default(),
                    )?;
                    let controls = shared.effects.iter().find(|e|e.kind=="color-controls").and_then(|e|e.color_controls.map(|c|
                        json!({"_class":"colorControls","isEnabled":e.visible,"brightness":c.brightness,
                            "contrast":c.contrast,"saturation":c.saturation,"hue":c.hue})));
                    json!({"_class":"sharedStyle", "do_objectID": sketch_shared_style_id(style_id), "name": shared.name,
                           "value": {"_class": "style", "do_objectID": sketch_id(style_id),
                                     "fills": paints, "borders": borders,
                                     "shadows": shadows, "innerShadows": inner_shadows,
                                     "blurs": modern_blurs(&blur, additional_blurs), "blur": blur, "borderOptions": border_options,
                                     "colorControls": controls.unwrap_or_else(||json!({"_class":"colorControls","isEnabled":false,"brightness":0.,"contrast":1.,"saturation":1.,"hue":0.}))}})
                }
                "text" => {
                    let style: Option<crate::font::TextStyle> =
                        serde_json::from_value(shared.value.clone()).ok();
                    let font_size = shared
                        .value
                        .get("fontSize")
                        .and_then(Value::as_f64)
                        .filter(|size| (1. ..=4096.).contains(size))
                        .unwrap_or(16.);
                    let original_face = system
                        .sketch_containers
                        .get("sharedStyleFidelity")
                        .and_then(|styles| styles.get(style_id))
                        .and_then(|f| f.pointer("/model/value/fontId"))
                        .and_then(Value::as_str)
                        .filter(|name| {
                            *name != "default"
                                && !name.is_empty()
                                && name.len() <= 128
                                && !name.chars().any(char::is_control)
                        });
                    let mut encoded = style.as_ref().map(|s| {
                        let mut descriptor = sketch_font_descriptor(doc, &mut images.font_weight_axes,
                            &s.font_id, font_size, s.weight, original_face);
                        let embedded_static = doc.fonts.contains_key(&s.font_id)
                            && !images.font_weight_axes.get(&s.font_id).copied().unwrap_or(false);
                        if !embedded_static && s.weight != 400. {
                            descriptor["attributes"]["variation"]["2003265652"] =
                                json!(s.weight.to_string().parse::<f64>().unwrap_or(f64::from(s.weight)));
                        }
                        for axis in &s.variations {
                            if let Ok(bytes) = axis.tag.as_bytes().try_into() {
                                descriptor["attributes"]["variation"][u32::from_be_bytes(bytes).to_string()] = json!(axis.value);
                            }
                        }
                        json!({
                            "_class": "textStyle",
                            "verticalAlignment":match s.vertical_align.as_str() { "center"=>1,"bottom"=>2,_=>0 },
                            "encodedAttributes": {
                                "MSAttributedStringFontAttribute": descriptor,
                                "kerning": s.letter_spacing,
                                "paragraphStyle": {"_class": "paragraphStyle",
                                    "alignment": paragraph_alignment(&s.align),
                                    "minimumLineHeight": if s.line_height_auto { 0. } else { s.line_height_at(font_size) },
                                    "maximumLineHeight": if s.line_height_auto { 0. } else { s.line_height_at(font_size) },
                                    "paragraphSpacing": s.paragraph_spacing,
                                    "firstLineHeadIndent": s.paragraph_indent,
                                    "allowsDefaultTighteningForTruncation": 0}
                            }
                        })
                    });
                    if let (Some(text), Some(color)) = (
                        encoded.as_mut(),
                        shared.value.get("color").and_then(Value::as_str),
                    ) {
                        text["encodedAttributes"]["MSAttributedStringColorAttribute"] =
                            hex_to_rgba(color, 1., images.color_settings.unwrap_or_default())?;
                    }
                    if let Some(text) = encoded.as_mut() {
                        if shared.value.get("underline").and_then(Value::as_bool) == Some(true) {
                            text["encodedAttributes"]["underlineStyle"] = json!(1);
                        }
                        if shared.value.get("strikethrough").and_then(Value::as_bool) == Some(true)
                        {
                            text["encodedAttributes"]["strikethroughStyle"] = json!(1);
                        }
                        match style.as_ref().map(|s| s.text_case) {
                            Some(crate::font::TextCase::Upper) => {
                                text["encodedAttributes"]["MSAttributedStringTextTransformAttribute"] =
                                    json!(1);
                            }
                            Some(crate::font::TextCase::Lower) => {
                                text["encodedAttributes"]["MSAttributedStringTextTransformAttribute"] =
                                    json!(2);
                            }
                            _ => {}
                        }
                    }
                    json!({"_class":"sharedStyle", "do_objectID": sketch_shared_style_id(style_id), "name": shared.name,
                           "value": {"_class":"style", "do_objectID": sketch_id(&format!("{style_id}-value")),
                               "textStyle": encoded.unwrap_or(Value::Null)}})
                }
                _ => continue,
            };
            // P0-4 container side: splice the style's preserved color
            // payloads (raw adaptable JSON / swatchID) and updatableColors
            // back at their recorded slots.
            let mut object = object;
            // Required Style members use the same defaults as ordinary layers.
            let value = &mut object["value"];
            for field in ["fills", "borders"] {
                if let Some(parts) = value.get_mut(field).and_then(Value::as_array_mut) {
                    for part in parts {
                        part.as_object_mut().unwrap().remove("noiseFillType");
                        if let Some(settings) = part["contextSettings"].as_object_mut() {
                            settings.remove("isProgressive");
                        }
                        if part.get("gradient").is_none() {
                            part["gradient"] = json!({"_class":"gradient", "gradientType":0, "elipseLength":0,
                                "from":"{0.5, 0}", "to":"{0.5, 1}", "stops":[
                                    {"_class":"gradientStop", "position":0, "color":part["color"]},
                                    {"_class":"gradientStop", "position":1, "color":part["color"]}]});
                        }
                    }
                }
            }
            if value
                .pointer("/textStyle/encodedAttributes/paragraphStyle/firstLineHeadIndent")
                .and_then(Value::as_f64)
                == Some(0.)
            {
                value["textStyle"]["encodedAttributes"]["paragraphStyle"]
                    .as_object_mut()
                    .unwrap()
                    .remove("firstLineHeadIndent");
            }
            value["startMarkerType"] = json!(0);
            value["endMarkerType"] = json!(0);
            let archived_miter = value
                .get("borderOptions")
                .and_then(|options| options.get("miterLimit"))
                .cloned()
                .unwrap_or(json!(10));
            value["miterLimit"] = archived_miter;
            value["windingRule"] = json!(1);
            if value.get("innerShadows").is_none() {
                value["innerShadows"] = json!([]);
            }
            if value.get("borderOptions").is_none() {
                value["borderOptions"] = json!({"_class":"borderOptions", "isEnabled":true,
                    "dashPattern":[], "lineCapStyle":0, "lineJoinStyle":0});
            }
            if let Some(options) = value["borderOptions"].as_object_mut() {
                for field in [
                    "startMarkerType",
                    "endMarkerType",
                    "miterLimit",
                    "windingRule",
                ] {
                    options.remove(field);
                }
                options.insert("isEnabled".into(), json!(true));
            }
            if value.get("colorControls").is_none() {
                value["colorControls"] = json!({"_class":"colorControls", "isEnabled":false,
                    "brightness":0, "contrast":1, "hue":0, "saturation":1});
            }
            if let Some(fidelity) = system
                .sketch_containers
                .get("sharedStyleFidelity")
                .and_then(|f| f.get(style_id))
            {
                if let Some(description) = fidelity["userDescription"].as_str() {
                    object["userDescription"] = json!(description);
                }
                if let Some(fade) = fidelity.get(SKETCH_FADE) {
                    let context = &mut object["value"]["contextSettings"];
                    if !context.is_object() {
                        *context =
                            json!({"_class":"graphicsContextSettings","blendMode":0,"opacity":1.});
                    }
                    restore_fade(context, fade);
                }
                if fidelity
                    .get("model")
                    .is_some_and(|model| shared_style_model_matches(model, shared))
                {
                    adaptable_apply_shared_style(&mut object, fidelity);
                }
            }
            if shared.kind == "paint" {
                let fidelity = system
                    .sketch_containers
                    .get("sharedStyleFidelity")
                    .and_then(|styles| styles.get(style_id));
                shared_corners::write(
                    &mut object["value"],
                    shared.sketch_corners.as_ref(),
                    fidelity,
                );
            }
            if shared.kind == "paint" && shared.effects.iter().any(effect_needs_legacy_model) {
                object["userInfo"] = json!({"com.futureox.design-kernel": {"legacyEffectModel": {
                    "native": native_effect_projection(&object["value"]), "effects": shared.effects
                }}});
            }
            if shared.kind == "paint" && stroke_needs_model_receipt(&shared.strokes) {
                let receipt = stroke_model_receipt(&object["value"], &shared.strokes);
                let user = object
                    .as_object_mut()
                    .expect("shared style object")
                    .entry("userInfo")
                    .or_insert_with(|| json!({}));
                if !user.is_object() {
                    *user = json!({});
                }
                let ns = user
                    .as_object_mut()
                    .expect("userInfo object")
                    .entry("com.futureox.design-kernel")
                    .or_insert_with(|| json!({}));
                if !ns.is_object() {
                    *ns = json!({});
                }
                ns.as_object_mut()
                    .expect("kernel userInfo object")
                    .insert("strokeModel".into(), receipt);
            }
            if shared.kind == "text" {
                layer_text_styles.push(object);
            } else {
                layer_styles.push(object);
            }
        }
    }

    let mut document = json!({
        "_class": "document",
        "do_objectID": sketch_id(&doc.id).to_ascii_uppercase(),
        "assets": {"_class": "assetCollection", "colors": [], "gradients": [], "images": [], "colorAssets": []},
        "colorSpace": color_space,
        "currentPageIndex": current_index,
        "pages": page_refs,
        "layerStyles": {"_class": "sharedStyleContainer", "objects": layer_styles},
        "layerTextStyles": {"_class": "sharedTextStyleContainer", "objects": layer_text_styles}
    });
    if let Some(system) = &doc.design_system {
        let ids: Map<String, Value> = system
            .styles
            .keys()
            .map(|id| (sketch_shared_style_id(id), json!(id)))
            .collect();
        let mut kernel_info = Map::new();
        kernel_info.insert("sharedStyleIds".into(), Value::Object(ids));
        if !system.sketch_datasets.is_empty() {
            // Sketch Data is a kernel-owned resource with no native Sketch
            // container. It rides our userInfo namespace so this application
            // round-trips datasets and bindings without inventing source fields.
            let datasets = system
                .sketch_datasets
                .values()
                .map(|dataset| {
                    serde_json::to_value(dataset.as_ref()).map_err(|e| Error::Io(e.to_string()))
                })
                .collect::<Result<Vec<_>>>()?;
            kernel_info.insert("sketchDatasets".into(), Value::Array(datasets));
        }
        document["userInfo"] = json!({"com.futureox.design-kernel": Value::Object(kernel_info)});
    }
    if let Some(payload) = prototype_variables {
        let user = document
            .as_object_mut()
            .expect("document object")
            .entry("userInfo")
            .or_insert_with(|| json!({}));
        if !user.is_object() {
            *user = json!({});
        }
        let ns = user
            .as_object_mut()
            .expect("userInfo object")
            .entry("com.futureox.design-kernel")
            .or_insert_with(|| json!({}));
        if !ns.is_object() {
            *ns = json!({});
        }
        ns.as_object_mut()
            .expect("kernel userInfo object")
            .insert("prototypeVariables".into(), payload);
    }
    start_points::write_names(doc, &mut document);
    let linear_composite_marker =
        doc.color_management
            .and_then(|settings| match settings.document_space {
                crate::color::ColorSpace::Srgb => Some("linearSrgbComposite"),
                crate::color::ColorSpace::DisplayP3 if !settings.uses_encoded_p3() => {
                    Some("linearDisplayP3Composite")
                }
                _ => None,
            });
    if let Some(marker) = linear_composite_marker {
        let user = document
            .as_object_mut()
            .expect("document object")
            .entry("userInfo")
            .or_insert_with(|| json!({}));
        if !user.is_object() {
            *user = json!({});
        }
        let ns = user
            .as_object_mut()
            .expect("userInfo object")
            .entry("com.futureox.design-kernel")
            .or_insert_with(|| json!({}));
        if !ns.is_object() {
            *ns = json!({});
        }
        ns.as_object_mut()
            .expect("kernel userInfo object")
            .insert(marker.into(), json!(true));
    }
    // P1-13: document-level containers return as imported. An edited foreign
    // layer style is written back below; an unchanged one stays byte-identical.
    // Foreign symbols are rebuilt from their local masters, with entries that
    // had no embedded copy appended raw.
    if let Some(system) = &doc.design_system {
        for (key, value) in &system.sketch_containers {
            if matches!(
                key.as_str(),
                "sharedStyleFidelity"
                    | "sharedStyleIds"
                    | swatches::IDS
                    | swatches::STYLES
                    | "foreignSymbolsUnresolved"
                    | "foreignVariantSetsUnresolved"
                    | "sketchAuxiliaryPages"
                    | "nonEmbeddedFontReferences"
                    | "nodeMetadata"
                    | "textSourceLayouts"
                    | "rulerData"
                    | "figDocument"
                    | "figRetainedStyles"
                    | "sketchDocumentColorSpace"
                    | "sketchStyleAliases"
                    | "sketchCheckedLibraries"
                    | "sketchPageMetadata"
                    | "sketchUser"
                    | "sketchCurrentPageId"
                    | "currentPageIndex"
                    | SKETCH_ASSET_IMAGE_BYTES
            ) {
                continue;
            }
            document[key] = value.clone();
        }
    }
    swatches::export(&mut document, doc)?;
    swatches::export_installed_styles(&mut document, doc)?;
    sync_foreign_paint_styles(&mut document, doc, &mut images)?;
    crate::interop_resources::export_fonts(doc, &mut document)?;
    let (foreign_variants, covered) = foreign_sets::export(doc, &mut images)?;
    if !foreign_variants.is_empty() {
        document["foreignVariantSets"] = Value::Array(foreign_variants);
    }
    let mut foreign_symbols = foreign_symbol_export(doc, &mut images, &covered)?;
    if let Some(system) = &doc.design_system
        && let Some(unresolved) = system
            .sketch_containers
            .get("foreignSymbolsUnresolved")
            .and_then(Value::as_array)
    {
        foreign_symbols.extend(unresolved.iter().cloned());
    }
    if !foreign_symbols.is_empty() {
        document["foreignSymbols"] = Value::Array(foreign_symbols);
    }
    export_sketch_asset_images(&mut document, doc, &mut images)?;
    validate_sketch_shared_style_ids(&document)?;
    let producer = json!({
        "app": "com.futureox.design-kernel",
        "appVersion": env!("CARGO_PKG_VERSION"),
        "build": 1,
        "commit": "interop",
        "version": archive_version,
        "compatibilityVersion": 99,
        "coeditCompatibilityVersion": archive_version,
        "variant": "NONAPPSTORE",
    });
    let mut meta = producer.clone();
    meta["created"] = producer;
    meta["pagesAndArtboards"] = json!(pages_and_artboards);
    meta["saveHistory"] = json!(["interop"]);

    let mut entries: Vec<(String, Vec<u8>)> = Vec::new();
    // Compact JSON halves the archive weight versus pretty printing (native
    // Sketch serializes compactly too) and keeps large real documents inside
    // the reader's per-entry budget.
    let push_json = |entries: &mut Vec<(String, Vec<u8>)>, name: &str, value: &Value| {
        entries.push((
            name.to_string(),
            serde_json::to_vec(value).unwrap_or_default(),
        ));
    };
    push_json(&mut entries, "meta.json", &meta);
    push_json(&mut entries, "document.json", &document);
    let user = doc
        .design_system
        .as_ref()
        .and_then(|system| system.sketch_containers.get("sketchUser"))
        .filter(|value| value.is_object())
        .cloned()
        .unwrap_or_else(|| json!({}));
    push_json(&mut entries, "user.json", &user);
    push_json(&mut entries, "archive.json", &json!({"version": 1}));
    entries.extend(page_entries);
    entries.extend(images.entries);
    write_sketch_zip(&entries)
}

// ---------------------------------------------------------------------------
// .fig import — delegated to Sketch's own fig2sketch converter
