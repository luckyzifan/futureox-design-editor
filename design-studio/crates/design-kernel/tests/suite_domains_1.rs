//! Consolidated `domains_1` integration suite. Links 12 stateless domain test
//! modules into a single executable to cut Cargo/Clippy link overhead.

#[path = "animation.rs"]
mod animation;

#[path = "arithmetic.rs"]
mod arithmetic;

#[path = "authoring.rs"]
mod authoring;

#[path = "blur.rs"]
mod blur;

#[path = "canvas.rs"]
mod canvas;

#[path = "color.rs"]
mod color;

#[path = "components.rs"]
mod components;

#[path = "component_property_variables.rs"]
mod component_property_variables;

#[path = "coverage64.rs"]
mod coverage64;

#[path = "editing.rs"]
mod editing;

#[path = "fidelity.rs"]
mod fidelity;

#[path = "freehand.rs"]
mod freehand;

#[path = "glass.rs"]
mod glass;
