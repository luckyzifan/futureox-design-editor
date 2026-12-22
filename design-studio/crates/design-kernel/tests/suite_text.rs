//! Consolidated `text` integration suite. Each original test file stays in
//! tests/ (fixture paths unchanged) and is included as a module so the whole
//! domain links into one test binary instead of one binary per file.

#[path = "font_render_perf_and_interop.rs"]
mod font_render_perf_and_interop;

#[path = "text_face_reuse.rs"]
mod text_face_reuse;

#[path = "text_features.rs"]
mod text_features;

#[path = "text_hug_anchor.rs"]
mod text_hug_anchor;

#[path = "text_hug_limits.rs"]
mod text_hug_limits;

#[path = "text_indent.rs"]
mod text_indent;

#[path = "text_paragraph.rs"]
mod text_paragraph;

#[path = "text_baseline_offset_5132.rs"]
mod text_baseline_offset_5132;
