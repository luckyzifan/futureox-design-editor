use super::{Engine, RenderOptions, View};
use crate::{
    math::Transform,
    scene::{Document, Paint},
};

std::thread_local! {
    static ACTIVE_PATTERN_SOURCES: std::cell::RefCell<std::collections::BTreeSet<String>> =
        const { std::cell::RefCell::new(std::collections::BTreeSet::new()) };
}

struct PatternSourceGuard(String);
impl Drop for PatternSourceGuard {
    fn drop(&mut self) {
        ACTIVE_PATTERN_SOURCES.with(|set| {
            set.borrow_mut().remove(&self.0);
        });
    }
}

/// Resolve a `kind == "pattern"` paint into a tiled RGBA8 image paint by
/// rasterizing its referenced `sourceNodeId` subtree in isolated local space.
/// Returns `Ok(None)` when the pattern has no source, the source is missing or
/// hidden, or a cyclic pattern reference is encountered.
pub(crate) fn resolve_pattern_paint(
    doc: &Document,
    paint: &Paint,
) -> Result<Option<Paint>, String> {
    if paint.kind != "pattern" {
        return Ok(None);
    }
    let Some(source_id) = paint.source_node_id.as_deref() else {
        return Ok(None);
    };
    let Some(source) = doc.nodes.get(source_id) else {
        return Ok(None);
    };
    if !source.visible
        || !source.width.is_finite()
        || !source.height.is_finite()
        || source.width <= 0.
        || source.height <= 0.
    {
        return Ok(None);
    }
    let entered = ACTIVE_PATTERN_SOURCES.with(|set| {
        let mut active = set.borrow_mut();
        if active.len() >= 8 || active.contains(source_id) {
            return false;
        }
        active.insert(source_id.to_owned());
        true
    });
    if !entered {
        return Ok(None);
    }
    let _guard = PatternSourceGuard(source_id.to_owned());

    let logical_w = source.width.max(1.);
    let logical_h = source.height.max(1.);
    let max_dim = logical_w.max(logical_h);
    // Fit both axes before allocating the tile. A minimum zoom of 1/4
    // cropped the far edge of sources larger than 4096 logical pixels.
    let raster_scale = (1024.0 / max_dim).min(2.0);
    let width = (logical_w * raster_scale).ceil().clamp(1.0, 1024.0) as u32;
    let height = (logical_h * raster_scale).ceil().clamp(1.0, 1024.0) as u32;

    let mut sub_nodes = crate::scene::DocumentNodes::default();
    let mut queue = std::collections::VecDeque::new();
    let mut seen = std::collections::BTreeSet::new();
    queue.push_back(source_id.to_owned());
    while let Some(id) = queue.pop_front() {
        if !seen.insert(id.clone()) {
            continue;
        }
        let orig = doc.nodes.get(&id).ok_or("Missing pattern source layer")?;
        let mut cloned = orig.clone();
        if id == source_id {
            cloned.transform = Transform::default();
        }
        cloned.component = None;
        cloned.component_set = false;
        cloned.component_set_properties.clear();
        cloned.instance = None;
        cloned.instance_origin = None;
        cloned.bindings.clear();
        cloned.style_refs.clear();
        cloned.variable_modes.clear();
        for child in &cloned.children {
            queue.push_back(child.clone());
        }
        for p in cloned
            .fills
            .iter()
            .chain(cloned.strokes.iter().map(|s| &s.paint))
        {
            if p.kind == "pattern"
                && let Some(ref_id) = p.source_node_id.as_deref()
                && doc.nodes.contains_key(ref_id)
            {
                queue.push_back(ref_id.to_owned());
            }
        }
        sub_nodes.insert(id, cloned);
    }

    // Pattern references can pull nodes outside the source subtree into
    // this miniature document. They must be reachable for validation, but
    // must not be drawn on the source tile's page. Detach the source root
    // if a dependency is its ancestor, so it cannot be visited twice.
    for node in sub_nodes.values_mut() {
        node.children.retain(|child| child != source_id);
    }
    let child_ids: std::collections::BTreeSet<&str> = sub_nodes
        .values()
        .flat_map(|node| node.children.iter().map(String::as_str))
        .collect();
    let dependency_roots: Vec<String> = sub_nodes
        .keys()
        .filter(|id| id.as_str() != source_id && !child_ids.contains(id.as_str()))
        .cloned()
        .collect();
    let mut pages = vec![crate::scene::Page {
        guides: Vec::new(),
        variable_modes: Default::default(),
        id: "pattern-page".into(),
        name: "Pattern".into(),
        children: vec![source_id.to_owned()],
        background: "#ffffff".into(),
    }];
    if !dependency_roots.is_empty() {
        pages.push(crate::scene::Page {
            guides: Vec::new(),
            variable_modes: Default::default(),
            id: "pattern-dependencies".into(),
            name: "Pattern dependencies".into(),
            children: dependency_roots,
            background: "#ffffff".into(),
        });
    }

    let profile = if doc.color_management.is_some() {
        crate::fidelity::RasterProfile::Figma
    } else {
        crate::fidelity::RasterProfile::Analytic
    };
    let mini_doc = Document {
        fd_compatibility: None,
        reviews: Vec::new(),
        design_system: None,
        prototype: None,
        schema_version: doc.schema_version.max(14),
        color_management: doc.color_management,
        raster_profile: Some(profile),
        id: "pattern-source".into(),
        name: "pattern-source".into(),
        pages,
        nodes: sub_nodes,
        fonts: doc.fonts.clone(),
        animations: Vec::new(),
    };
    let mut engine = Engine::new();
    engine.install_document(mini_doc)?;
    let opts = RenderOptions {
        animation: None,
        page_id: "pattern-page".into(),
        width,
        height,
        view: View {
            x: 0.,
            y: 0.,
            zoom: raster_scale,
        },
        transparent: true,
        grid: false,
        pixel_preview: None,
        raster_profile: profile,
        interactive_effects: false,
        checkerboard: false,
    };
    let png_bytes = if let Some(cm) = doc.color_management {
        let out =
            if cm.uses_encoded_p3() || cm.document_space == crate::color::ColorSpace::DisplayP3 {
                crate::color::ColorOutput {
                    space: crate::color::ColorSpace::DisplayP3,
                    ..Default::default()
                }
            } else {
                crate::color::ColorOutput::default()
            };
        engine.render_color_png(&opts, out)?
    } else {
        let rgba = engine.render(&opts)?;
        let mut bytes = Vec::new();
        let mut info = png::Info::with_size(width, height);
        info.color_type = png::ColorType::Rgba;
        info.bit_depth = png::BitDepth::Eight;
        info.srgb = Some(png::SrgbRenderingIntent::Perceptual);
        png::Encoder::with_info(&mut bytes, info)
            .map_err(|e| e.to_string())?
            .write_header()
            .and_then(|mut w| w.write_image_data(&rgba))
            .map_err(|e| e.to_string())?;
        bytes
    };
    use base64::Engine as _;
    let uri = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&png_bytes)
    );
    let mut tile = paint
        .tile
        .clone()
        .unwrap_or_else(crate::pattern_fill::PatternTile::native);
    if !tile.is_active() {
        tile.mode = crate::pattern_fill::GRID.into();
    }
    if tile.size[0] <= 0. {
        tile.size[0] = logical_w;
    }
    if tile.size[1] <= 0. {
        tile.size[1] = logical_h;
    }
    let mut resolved = paint.clone();
    resolved.kind = "image".into();
    resolved.fit = "cover".into();
    resolved.image = Some(std::sync::Arc::from(uri));
    resolved.source_node_id = None;
    resolved.tile = Some(tile);
    Ok(Some(resolved))
}
