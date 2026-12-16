//! Consolidated `sketch_1` integration suite. Each original test file stays in
//! tests/ (fixture paths unchanged) and is included as a module so the whole
//! domain links into one test binary instead of one binary per file.

#[path = "sketch_adaptable_color.rs"]
mod sketch_adaptable_color;

#[path = "sketch_automation_symbols.rs"]
mod sketch_automation_symbols;

#[path = "sketch_blur_import.rs"]
mod sketch_blur_import;

#[path = "sketch_carbon_layer_style.rs"]
mod sketch_carbon_layer_style;

#[path = "sketch_center_dashes.rs"]
mod sketch_center_dashes;

#[path = "sketch_color_interpolation.rs"]
mod sketch_color_interpolation;

#[path = "sketch_color_profiles.rs"]
mod sketch_color_profiles;

#[path = "sketch_compound_paths.rs"]
mod sketch_compound_paths;

#[path = "sketch_container_pixels.rs"]
mod sketch_container_pixels;

#[path = "sketch_curve_modes.rs"]
mod sketch_curve_modes;

#[path = "sketch_curve_point_encoding.rs"]
mod sketch_curve_point_encoding;

#[path = "sketch_document_metadata.rs"]
mod sketch_document_metadata;

#[path = "sketch_font_resources.rs"]
mod sketch_font_resources;

#[path = "sketch_fonts_uswds_icons_1263_82_891.rs"]
mod sketch_fonts_uswds_icons_1263_82_891;

#[path = "sketch_format_contract.rs"]
mod sketch_format_contract;

#[path = "sketch_image_adjust_3646.rs"]
mod sketch_image_adjust_3646;

#[path = "sketch_frame_background_figma.rs"]
mod sketch_frame_background_figma;

#[path = "sketch_frame_constraints.rs"]
mod sketch_frame_constraints;

#[path = "sketch_gradient_borders.rs"]
mod sketch_gradient_borders;

#[path = "sketch_legacy_layers.rs"]
mod sketch_legacy_layers;

#[path = "sketch_layer_identity.rs"]
mod sketch_layer_identity;

#[path = "sketch_mask.rs"]
mod sketch_mask;

#[path = "sketch_miter_limit.rs"]
mod sketch_miter_limit;

#[path = "sketch_native_display.rs"]
mod sketch_native_display;

#[path = "sketch_native_flip_contract.rs"]
mod sketch_native_flip_contract;

#[path = "sketch_native_native_contract.rs"]
mod sketch_native_native_contract;

#[path = "sketch_native_preview_contract.rs"]
mod sketch_native_preview_contract;
