use super::{Document, Error, FigFiles, Point};
use serde_json::json;
use std::collections::BTreeMap;

/// Source-only metadata retained in `meta.json` so Futureox archives preserve
/// Sketch line boxes, unresolved fallback weights, and Sketch backdrop blur
/// semantics without altering the native `canvas.fig` wire stream.
#[derive(Default)]
pub(super) struct RetainedFigMeta {
    pub line_box_baselines: BTreeMap<String, String>,
    pub fallback_weights: BTreeMap<String, f32>,
    pub sketch_backdrop_effects: BTreeMap<String, Vec<usize>>,
}

impl RetainedFigMeta {
    pub fn record_fallback_weight(&mut self, session: u32, local: u32, weight: f32) {
        if self.fallback_weights.len() < 512 && weight.is_finite() && (1.0..=1000.0).contains(&weight) {
            self.fallback_weights.insert(format!("{session}:{local}"), weight);
        }
    }

    pub fn record_sketch_backdrop(&mut self, session: u32, local: u32, index: usize) {
        if index >= 32 {
            return;
        }
        let key = format!("{session}:{local}");
        if !self.sketch_backdrop_effects.contains_key(&key) && self.sketch_backdrop_effects.len() >= 512 {
            return;
        }
        let list = self.sketch_backdrop_effects.entry(key).or_default();
        if list.len() < 32 && !list.contains(&index) {
            list.push(index);
        }
    }
}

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
    if !files.retained.line_box_baselines.is_empty() {
        meta["futureox_text_line_box_baselines"] = json!(files.retained.line_box_baselines);
    }
    if !files.retained.fallback_weights.is_empty() {
        meta["futureox_text_fallback_weights"] = json!(files.retained.fallback_weights);
    }
    if !files.retained.sketch_backdrop_effects.is_empty() {
        meta["futureox_sketch_backdrop_effects"] = json!(files.retained.sketch_backdrop_effects);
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
