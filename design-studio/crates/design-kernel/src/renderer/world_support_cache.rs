use super::Engine;
use crate::scene::Document;

/// CPU display frames use the same camera-scoped world support as GPU camera
/// preparation so each tile can reject offscreen subtrees before flattening
/// paths or shaping text. The index is retained per document revision and page
/// across tile requests, bounded by the host ledger.
pub(super) fn ensure_render_world_support(
    engine: &mut Engine,
    page_id: &str,
) -> Result<Option<std::sync::Arc<crate::world_support::WorldSupport>>, String> {
    let Some((revision, quantized, _)) = engine.static_scene_revision() else {
        engine.world_support = None;
        return Ok(None);
    };
    if !engine.world_support.as_ref().is_some_and(|cache| {
        cache.revision == revision && cache.page == page_id && cache.quantized == quantized
    }) {
        engine.world_support = None;
        let base_used = engine.frame_scene.bytes().saturating_add(
            engine
                .source_compile_context
                .as_ref()
                .map_or(0, |context| context.reserved_bytes),
        );
        let allowance = (64 * 1024 * 1024_usize)
            .saturating_sub(base_used)
            .saturating_sub(engine.camera_residency.bytes());
        let shared_doc = engine.doc.as_ref().ok_or("Load document first")?;
        let doc: &Document = shared_doc;
        let page = doc
            .pages
            .iter()
            .find(|page| page.id == page_id)
            .ok_or("Page not found")?;
        let index = crate::world_support::WorldSupport::build(
            doc,
            &page.children,
            &engine.fonts,
            allowance,
        )?
        .unwrap_or_else(crate::world_support::WorldSupport::disabled);
        let properties = engine
            .source_compile_context
            .as_ref()
            .map(|context| context.properties)
            .unwrap_or_else(|| crate::gpu::PageProperties::build(doc, &page.children));
        engine.world_support = Some(crate::world_support::Cache {
            revision,
            page: page_id.to_owned(),
            quantized,
            index: std::sync::Arc::new(index),
            margin: None,
            properties,
        });
    }
    Ok(engine
        .world_support
        .as_ref()
        .map(|cache| std::sync::Arc::clone(&cache.index)))
}
