//! Consolidated `sketch_2` integration suite. Each original test file stays in
//! tests/ (fixture paths unchanged) and is included as a module so the whole
//! domain links into one test binary instead of one binary per file.

#[path = "issue_3791_sketch_param_corners.rs"]
mod issue_3791_sketch_param_corners;

#[path = "sketch_native_resize_ancestry_contract.rs"]
mod sketch_native_resize_ancestry_contract;

#[path = "sketch_native_text_contract.rs"]
mod sketch_native_text_contract;

#[path = "sketch_official_reference.rs"]
mod sketch_official_reference;

#[path = "sketch_opentype.rs"]
mod sketch_opentype;

#[path = "sketch_overrides.rs"]
mod sketch_overrides;

#[path = "sketch_own_basic_shape_preview.rs"]
mod sketch_own_basic_shape_preview;

#[path = "sketch_poster_line_breaks.rs"]
mod sketch_poster_line_breaks;

#[path = "sketch_radial_import.rs"]
mod sketch_radial_import;

#[path = "sketch_relative_stack.rs"]
mod sketch_relative_stack;

#[path = "sketch_sections.rs"]
mod sketch_sections;

#[path = "sketch_shadow_and_progressive_native_parity.rs"]
mod sketch_shadow_and_progressive_native_parity;

#[path = "sketch_shadow_matrix_measure.rs"]
mod sketch_shadow_matrix_measure;

#[path = "sketch_shared_resources.rs"]
mod sketch_shared_resources;

#[path = "sketch_shared_styles.rs"]
mod sketch_shared_styles;

#[path = "sketch_smart_layout.rs"]
mod sketch_smart_layout;

#[path = "sketch_srgb_composite.rs"]
mod sketch_srgb_composite;

#[path = "sketch_stack_roundtrip.rs"]
mod sketch_stack_roundtrip;

#[path = "sketch_symbol_master_background.rs"]
mod sketch_symbol_master_background;

#[path = "sketch_hotspot_tint_overrides_6039.rs"]
mod sketch_hotspot_tint_overrides_6039;

#[path = "sketch_templates.rs"]
mod sketch_templates;

#[path = "sketch_text_attrs.rs"]
mod sketch_text_attrs;

#[path = "sketch_text_behaviour.rs"]
mod sketch_text_behaviour;

#[path = "sketch_tints_corners_controls_mask.rs"]
mod sketch_tints_corners_controls_mask;

#[path = "sketch_uswds_colors_measure.rs"]
mod sketch_uswds_colors_measure;

#[path = "sketch_vector_edge_preview.rs"]
mod sketch_vector_edge_preview;

#[path = "sketch_fidelity_compat_2821_2824.rs"]
mod sketch_fidelity_compat_2821_2824;

#[path = "sketch_export_fidelity_3728_3712.rs"]
mod sketch_export_fidelity_3728_3712;

#[path = "sketch_export_compat_4823.rs"]
mod sketch_export_compat_4823;

#[path = "vector_net_wave_1217.rs"]
mod vector_net_wave_1217;

#[path = "vector_svg_wave_1218.rs"]
mod vector_svg_wave_1218;

#[path = "sketch_instance_fig_roundtrip_3782_3765.rs"]
mod sketch_instance_fig_roundtrip_3782_3765;

#[path = "sketch_fidelity_4622_4660.rs"]
mod sketch_fidelity_4622_4660;

#[path = "sketch_layout_parity_4615_4619.rs"]
mod sketch_layout_parity_4615_4619;

#[path = "sketch_blank_layout_receipts_4801.rs"]
mod sketch_blank_layout_receipts_4801;

#[path = "sketch_r9_4686_4689_4690_4691.rs"]
mod sketch_r9_4686_4689_4690_4691;

#[path = "issue_5150_sketch_roundtrip.rs"]
mod issue_5150_sketch_roundtrip;

#[path = "issue_5261_text_style_roundtrip.rs"]
mod issue_5261_text_style_roundtrip;

#[path = "sketch_sections_stack_5871.rs"]
mod sketch_sections_stack_5871;

#[path = "sketch_text_interop_5905.rs"]
mod sketch_text_interop_5905;

#[path = "issues_5839_5844_sketch_styles_proto.rs"]
mod issues_5839_5844_sketch_styles_proto;

#[path = "issues_7531_7532_sketch_import_compat.rs"]
mod issues_7531_7532_sketch_import_compat;

#[path = "issues_7766_7936_sketch_interop.rs"]
mod issues_7766_7936_sketch_interop;
