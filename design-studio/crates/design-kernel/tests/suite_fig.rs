//! Consolidated `fig` integration suite. Each original test file stays in
//! tests/ (fixture paths unchanged) and is included as a module so the whole
//! domain links into one test binary instead of one binary per file.

#[path = "fig_text_style_relaxed_export.rs"]
mod fig_text_style_relaxed_export;

#[path = "fig_geometry.rs"]
mod fig_geometry;

#[path = "fig_import_acceptance.rs"]
mod fig_import_acceptance;

#[path = "fig_instance_overrides.rs"]
mod fig_instance_overrides;

#[path = "fig_local_assets_export.rs"]
mod fig_local_assets_export;

#[path = "figma_6049_6050.rs"]
mod figma_6049_6050;

#[path = "fig_mesh_text_path_export.rs"]
mod fig_mesh_text_path_export;

#[path = "fig_miter_page_background.rs"]
mod fig_miter_page_background;

#[path = "fig_products_export_fidelity.rs"]
mod fig_products_export_fidelity;

#[path = "fig_sketch_converter_path.rs"]
mod fig_sketch_converter_path;

#[path = "fig_sketch_outline_pixels_3647.rs"]
mod fig_sketch_outline_pixels_3647;

#[path = "fig_sketch_section_edge_pixels_5640.rs"]
mod fig_sketch_section_edge_pixels_5640;

#[path = "fig_visual_semantics.rs"]
mod fig_visual_semantics;

#[path = "figma_corners.rs"]
mod figma_corners;

#[path = "figma_glass_appearance.rs"]
mod figma_glass_appearance;

#[path = "figma_gradient.rs"]
mod figma_gradient;

#[path = "issues_3147_3150_3159_3161_3164.rs"]
mod issues_3147_3150_3159_3161_3164;

#[path = "figma_group_gradient_opacity.rs"]
mod figma_group_gradient_opacity;

#[path = "figma_mask.rs"]
mod figma_mask;

#[path = "figma_mcp_filter.rs"]
mod figma_mcp_filter;

#[path = "figma_rounded_boolean_coverage.rs"]
mod figma_rounded_boolean_coverage;

#[path = "figma_sampling.rs"]
mod figma_sampling;

#[path = "figma_software_profile_gap.rs"]
mod figma_software_profile_gap;

#[path = "figma_strict_parity_180.rs"]
mod figma_strict_parity_180;

#[path = "fig_issues_2817_2820.rs"]
mod fig_issues_2817_2820;

#[path = "figma_viewport_backdrop.rs"]
mod figma_viewport_backdrop;

#[path = "wave_1218_pattern.rs"]
mod wave_1218_pattern;

#[path = "fig_wire_compatibility.rs"]
mod fig_wire_compatibility;

#[path = "fig_117_sketch_fidelity_5140.rs"]
mod fig_117_sketch_fidelity_5140;

#[path = "fig_auto_line_height_2475.rs"]
mod fig_auto_line_height_2475;

#[path = "fig_sketch_archive_fidelity_3129_3149.rs"]
mod fig_sketch_archive_fidelity_3129_3149;

#[path = "fig_overlay_destination_3826.rs"]
mod fig_overlay_destination_3826;

#[path = "fig_export_component_scale_3747.rs"]
mod fig_export_component_scale_3747;

#[path = "fig_prototype_roundtrip_4408.rs"]
mod fig_prototype_roundtrip_4408;

#[path = "fig_issues_4403_4404_4405.rs"]
mod fig_issues_4403_4404_4405;

#[path = "issues_4368_4371.rs"]
mod issues_4368_4371;

#[path = "large_doc_io_limits_4624_4650.rs"]
mod large_doc_io_limits_4624_4650;

#[path = "fig_component_property_variable_alias_5687.rs"]
mod fig_component_property_variable_alias_5687;

#[path = "fig_issues_5926.rs"]
mod fig_issues_5926;

#[path = "fig_issues_6622_6667_6847.rs"]
mod fig_issues_6622_6667_6847;

#[path = "issue_6673_fig_kiwi_roundtrip.rs"]
mod issue_6673_fig_kiwi_roundtrip;

#[path = "issues_7421_7422_text_lists.rs"]
mod issues_7421_7422_text_lists;

#[path = "issue_7937_fig_nonfinite.rs"]
mod issue_7937_fig_nonfinite;

#[path = "issues_7563_7631_8006_8116.rs"]
mod issues_7563_7631_8006_8116;
