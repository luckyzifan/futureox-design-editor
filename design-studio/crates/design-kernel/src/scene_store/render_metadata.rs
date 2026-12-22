//! Render-only projection of authenticated metadata. Foreign round-trip blobs,
//! reviews and provenance remain cold; the complete prefix retains them for
//! edits and export. Styles/variables/fonts remain full semantic dependencies.
use super::*;
use crate::design_system::{
    Collection, DesignSystem, FontSource, LibraryVersion, SharedStyle, Variable,
};
use serde::de::{Deserializer, IgnoredAny, MapAccess, Visitor};
use std::fmt;

#[derive(Deserialize)]
pub(super) struct RenderMetadata {
    pub generation: String,
    document: RenderDocument,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RenderDocument {
    schema_version: u32,
    id: String,
    name: String,
    pages: Vec<crate::scene::Page>,
    #[serde(default)]
    color_management: Option<crate::color::ColorSettings>,
    #[serde(default)]
    raster_profile: Option<crate::fidelity::RasterProfile>,
    #[serde(default)]
    fonts: BTreeMap<String, crate::font::FontResource>,
    #[serde(default)]
    design_system: Option<RenderDesignSystem>,
}
#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct RenderDesignSystem {
    raster_assets: BTreeMap<String, std::sync::Arc<str>>,
    font_sources: BTreeMap<String, FontSource>,
    #[serde(deserialize_with = "deserialize_render_sketch_containers")]
    sketch_containers: BTreeMap<String, serde_json::Value>,
    collections: BTreeMap<String, Collection>,
    variables: BTreeMap<String, Variable>,
    active_modes: BTreeMap<String, String>,
    styles: BTreeMap<String, SharedStyle>,
    libraries: BTreeMap<String, LibraryVersion>,
}

struct RenderBindings(serde_json::Map<String, serde_json::Value>);

impl<'de> Deserialize<'de> for RenderBindings {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct BindingsVisitor;
        impl<'de> Visitor<'de> for BindingsVisitor {
            type Value = RenderBindings;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("a nodeMetadata bindings object")
            }
            fn visit_map<M: MapAccess<'de>>(self, mut map: M) -> Result<Self::Value, M::Error> {
                let mut kept = serde_json::Map::new();
                while let Some(key) = map.next_key::<Cow<'de, str>>()? {
                    match key.as_ref() {
                        "sketchSourceBitmap"
                        | "sketchSourceCoverImageFill"
                        | "sketchSourceGroup"
                        | crate::sketch_keys::NATIVE_PASS_THROUGH
                        | "sketchPortableZoomBlur"
                        | "sketchIncludeBackgroundInInstance"
                        | "instanceOf"
                        | "sketchRoundCorners"
                        | "sketchSourceFonts"
                        | crate::text_model::SOURCE_WEIGHT_AXES_BINDING
                        | "sketchLineSpacingBehaviour"
                        | crate::sketch_keys::SOURCE_GRADIENTS => {
                            let val: serde_json::Value = map.next_value()?;
                            kept.insert(key.into_owned(), val);
                        }
                        crate::sketch_keys::SOURCE_BLUR | "sketchSourceStyleFontDescriptor" => {
                            let _: IgnoredAny = map.next_value()?;
                            kept.insert(key.into_owned(), serde_json::Value::String(String::new()));
                        }
                        _ => {
                            let _: IgnoredAny = map.next_value()?;
                        }
                    }
                }
                Ok(RenderBindings(kept))
            }
        }
        deserializer.deserialize_any(BindingsVisitor)
    }
}

struct RenderNodeEntry(Option<serde_json::Map<String, serde_json::Value>>);

impl<'de> Deserialize<'de> for RenderNodeEntry {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct EntryVisitor;
        impl<'de> Visitor<'de> for EntryVisitor {
            type Value = RenderNodeEntry;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("a nodeMetadata entry")
            }
            fn visit_map<M: MapAccess<'de>>(self, mut map: M) -> Result<Self::Value, M::Error> {
                let mut bindings = None;
                while let Some(key) = map.next_key::<Cow<'de, str>>()? {
                    if key.as_ref() == "bindings" {
                        let parsed: RenderBindings = map.next_value()?;
                        if !parsed.0.is_empty() {
                            bindings = Some(parsed.0);
                        }
                    } else {
                        let _: IgnoredAny = map.next_value()?;
                    }
                }
                Ok(RenderNodeEntry(bindings))
            }
        }
        deserializer.deserialize_any(EntryVisitor)
    }
}

struct RenderNodeMetadata(serde_json::Map<String, serde_json::Value>);

impl<'de> Deserialize<'de> for RenderNodeMetadata {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct MetadataVisitor;
        impl<'de> Visitor<'de> for MetadataVisitor {
            type Value = RenderNodeMetadata;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("a nodeMetadata map")
            }
            fn visit_map<M: MapAccess<'de>>(self, mut map: M) -> Result<Self::Value, M::Error> {
                let mut out = serde_json::Map::new();
                while let Some(node_id) = map.next_key::<String>()? {
                    let entry: RenderNodeEntry = map.next_value()?;
                    if let Some(bindings) = entry.0 {
                        out.insert(node_id, serde_json::json!({ "bindings": bindings }));
                    }
                }
                Ok(RenderNodeMetadata(out))
            }
        }
        deserializer.deserialize_any(MetadataVisitor)
    }
}

fn deserialize_render_sketch_containers<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<BTreeMap<String, serde_json::Value>, D::Error> {
    struct ContainersVisitor;
    impl<'de> Visitor<'de> for ContainersVisitor {
        type Value = BTreeMap<String, serde_json::Value>;
        fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
            f.write_str("a sketchContainers map")
        }
        fn visit_map<M: MapAccess<'de>>(self, mut map: M) -> Result<Self::Value, M::Error> {
            let mut containers = BTreeMap::new();
            while let Some(key) = map.next_key::<Cow<'de, str>>()? {
                match key.as_ref() {
                    crate::sketch_keys::DOCUMENT_COLOR_SPACE => {
                        let value: serde_json::Value = map.next_value()?;
                        containers.insert(key.into_owned(), value);
                    }
                    "textSourceLayouts" => {
                        let value: serde_json::Value = map.next_value()?;
                        if value.as_object().is_some_and(|obj| !obj.is_empty()) {
                            containers.insert(key.into_owned(), value);
                        }
                    }
                    "nodeMetadata" => {
                        let parsed: RenderNodeMetadata = map.next_value()?;
                        if !parsed.0.is_empty() {
                            containers
                                .insert(key.into_owned(), serde_json::Value::Object(parsed.0));
                        }
                    }
                    _ => {
                        let _: IgnoredAny = map.next_value()?;
                    }
                }
            }
            Ok(containers)
        }
    }
    deserializer.deserialize_map(ContainersVisitor)
}

impl RenderMetadata {
    pub(super) fn document(self) -> Document {
        let d = self.document;
        Document {
            fd_compatibility: None,
            reviews: vec![],
            prototype: None,
            animations: vec![],
            nodes: Default::default(),
            schema_version: d.schema_version,
            id: d.id,
            name: d.name,
            pages: d.pages,
            color_management: d.color_management,
            raster_profile: d.raster_profile,
            fonts: d.fonts,
            design_system: d.design_system.map(|s| DesignSystem {
                raster_assets: s.raster_assets,
                font_sources: s.font_sources,
                motion_text_styles: BTreeMap::new(),
                annotation_categories: Vec::new(),
                sketch_containers: s.sketch_containers,
                sketch_datasets: BTreeMap::new(),
                collections: s.collections,
                variables: s.variables,
                active_modes: s.active_modes,
                styles: s.styles,
                libraries: s.libraries,
            }),
        }
    }
}
