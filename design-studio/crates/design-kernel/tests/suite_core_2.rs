//! Consolidated `core_2` integration suite. Each original test file stays in
//! tests/ (fixture paths unchanged) and is included as a module so the whole
//! domain links into one test binary instead of one binary per file.

#[path = "individual_strokes.rs"]
mod individual_strokes;

#[path = "inner_shadow_pose_damage.rs"]
mod inner_shadow_pose_damage;

#[path = "interactive_tier.rs"]
mod interactive_tier;

#[path = "issue197_gaussian_zoom.rs"]
mod issue197_gaussian_zoom;

#[path = "issue_1331_rounded_export.rs"]
mod issue_1331_rounded_export;

#[path = "issue_2086_drop_shadow.rs"]
mod issue_2086_drop_shadow;

#[path = "issue_2454_sketch_corner_export.rs"]
mod issue_2454_sketch_corner_export;

#[path = "issue_284_shadow.rs"]
mod issue_284_shadow;

#[path = "linear_blend.rs"]
mod linear_blend;

#[path = "linear_tile_cache.rs"]
mod linear_tile_cache;

#[path = "local_edit_damage.rs"]
mod local_edit_damage;

#[path = "local_tools.rs"]
mod local_tools;

#[path = "mask_picking.rs"]
mod mask_picking;

#[path = "mask_precision.rs"]
mod mask_precision;

#[path = "mesh_brush_hierarchy.rs"]
mod mesh_brush_hierarchy;

#[path = "mutation_semantics.rs"]
mod mutation_semantics;

#[path = "native_hash_identity.rs"]
mod native_hash_identity;

#[path = "noise_fill.rs"]
mod noise_fill;

#[path = "offset_path.rs"]
mod offset_path;

#[path = "parsed_source_window.rs"]
mod parsed_source_window;

#[path = "pattern_fill.rs"]
mod pattern_fill;

#[path = "point_guard.rs"]
mod point_guard;

#[path = "prepare_invalidation_equivalence.rs"]
mod prepare_invalidation_equivalence;

#[path = "progressive_background_blur.rs"]
mod progressive_background_blur;

#[path = "prototype_action_schema.rs"]
mod prototype_action_schema;

#[path = "raster_oracle.rs"]
mod raster_oracle;

#[path = "raster_safety.rs"]
mod raster_safety;

#[path = "retained_nested_scope.rs"]
mod retained_nested_scope;

#[path = "rgba_conversion.rs"]
mod rgba_conversion;

#[path = "rotation_transform_2968.rs"]
mod rotation_transform_2968;
