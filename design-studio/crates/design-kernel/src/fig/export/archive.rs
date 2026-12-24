use super::{Document, Error, FigFiles, Point};
use serde_json::json;

pub(super) fn page_thumbnail(doc: Document, font: &[u8]) -> Option<Vec<u8>> {
    if doc.nodes.len() > 100_000 {
        return None;
    }
    let page = doc.pages.first()?;
    let mut x0 = f64::INFINITY;
    let mut y0 = f64::INFINITY;
    let mut x1 = f64::NEG_INFINITY;
    let mut y1 = f64::NEG_INFINITY;
    for id in &page.children {
        let n = doc.nodes.get(id)?;
        if !n.visible {
            continue;
        }
        for x in [0., n.width] {
            for y in [0., n.height] {
                let p = n.transform.point(Point::new(x, y));
                x0 = x0.min(p.x);
                y0 = y0.min(p.y);
                x1 = x1.max(p.x);
                y1 = y1.max(p.y);
            }
        }
    }
    if x1 <= x0 || y1 <= y0 {
        return None;
    }
    let id = page.id.clone();
    let mut engine = crate::Engine::new();
    if !font.is_empty() {
        engine.load_font(font).ok()?;
    }
    crate::navigation_image::render_fit(&mut engine, doc, id, [x0, y0, x1 - x0, y1 - y0], 128)
        .ok()
        .map(|preview| preview.png)
}

// Sketch's FIG reader expects an uncompressed canvas and an actual PNG.
// An unavailable preview must not block export or impersonate page content.
const APP_ICON: &[u8] = include_bytes!(
    "../../../../../../frontend/design-desktop/assets/branding/futureox-desgin-32.png"
);

pub(super) fn archive_fig(files: FigFiles, thumbnail: Option<&[u8]>) -> Result<Vec<u8>, Error> {
    let mut meta = json!({
        "file_name": files.name,
        "exported_at": "2026-12-01T00:00:00Z",
        // Native Figma ignores unknown meta.json keys. Our readers use this
        // author marker to restore Auto line height from PERCENT 100 without
        // the native derived-text cache that cannot be synthesized safely.
        "generator": "futureox-design",
        "thumbnail_source": if thumbnail.is_some() { "first-page" } else { "application-icon" },
    });
    if !files.retained_line_box_baselines.is_empty() {
        meta["futureox_text_line_box_baselines"] = json!(files.retained_line_box_baselines);
    }
    if !files.retained_font_sources.is_empty() {
        meta["futureox_font_sources"] = json!(files.retained_font_sources);
    }
    if !files.retained_font_sources.is_empty() {
        meta["futureox_font_sources"] = json!(files.retained_font_sources);
    }
    if !files.retained_font_sources.is_empty() {
        meta["futureox_font_sources"] = json!(files.retained_font_sources);
    }
    if !files.retention.local_auto_line_heights.is_empty() {
        meta["futureox_local_auto_line_heights"] = json!(files.retention.local_auto_line_heights);
    }
    if !files.retention.text_weights.is_empty() {
        meta["futureox_text_weights"] = json!(files.retention.text_weights);
    }
    if !files.retention.text_paragraph_fixed.is_empty() {
        let paragraphs: serde_json::Map<String, serde_json::Value> = files
            .retention
            .text_paragraph_fixed
            .into_iter()
            .map(|(key, (minimum, maximum, run_line_height))| {
                let value = match run_line_height {
                    Some(height) => json!([minimum, maximum, height]),
                    None => json!([minimum, maximum]),
                };
                (key, value)
            })
            .collect();
        meta["futureox_text_paragraph_fixed"] = serde_json::Value::Object(paragraphs);
    }
    if !files.retention.effect_flags.is_empty() {
        meta["futureox_effect_flags"] = json!(files.retention.effect_flags);
    }
    if let Some(variable_collections) = files.retention.variable_collections {
        meta["futureox_variable_collections"] = variable_collections;
    }
    if !files.retention.network_handles.is_empty() {
        let handles: std::collections::BTreeMap<String, std::collections::BTreeMap<String, u8>> =
            files
                .retention
                .network_handles
                .into_iter()
                .map(|(key, edges)| {
                    (
                        key,
                        edges
                            .into_iter()
                            .map(|(index, bits)| (index.to_string(), bits))
                            .collect(),
                    )
                })
                .collect();
        meta["futureox_network_handles"] = json!(handles);
    }
    let meta_bytes = serde_json::to_vec(&meta).map_err(|e| Error::Io(e.to_string()))?;

    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    let opts = zip::write::SimpleFileOptions::default();
    zip.start_file("meta.json", opts)
        .map_err(|e| Error::Io(e.to_string()))?;
    std::io::Write::write_all(&mut zip, &meta_bytes).map_err(|e| Error::Io(e.to_string()))?;
    let stored = opts.compression_method(zip::CompressionMethod::Stored);
    zip.start_file("canvas.fig", stored)
        .map_err(|e| Error::Io(e.to_string()))?;
    std::io::Write::write_all(&mut zip, &files.canvas).map_err(|e| Error::Io(e.to_string()))?;
    zip.start_file("thumbnail.png", stored)
        .map_err(|e| Error::Io(e.to_string()))?;
    std::io::Write::write_all(&mut zip, thumbnail.unwrap_or(APP_ICON))
        .map_err(|e| Error::Io(e.to_string()))?;
    for (hash, img_bytes) in &files.images {
        // Embedded raster images (PNG/JPEG/WebP/GIF) are already compressed; storing
        // them avoids spending tens of seconds re-deflating 50+ MiB in WASM.
        zip.start_file(format!("images/{hash}"), stored)
            .map_err(|e| Error::Io(e.to_string()))?;
        std::io::Write::write_all(&mut zip, img_bytes).map_err(|e| Error::Io(e.to_string()))?;
    }
    Ok(zip
        .finish()
        .map_err(|e| Error::Io(e.to_string()))?
        .into_inner())
}
