//! Consolidated `layout` integration suite. Each original test file stays in
//! tests/ (fixture paths unchanged) and is included as a module so the whole
//! domain links into one test binary instead of one binary per file.

#[path = "component_property_text_export.rs"]
mod component_property_text_export;

#[path = "component_slots.rs"]
mod component_slots;

#[path = "variable_modes.rs"]
mod variable_modes;

#[path = "open_issues_regression_1222.rs"]
mod open_issues_regression_1222;

#[path = "issue_5584_scale_text_constraints.rs"]
mod issue_5584_scale_text_constraints;

#[path = "issue_6175_numeric_boundaries.rs"]
mod issue_6175_numeric_boundaries;
