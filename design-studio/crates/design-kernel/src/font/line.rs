use serde::Serialize;

pub(super) fn cluster_baseline_offset(
    runs: &[crate::font::TextRun],
    cluster: usize,
    style: &crate::font::TextStyle,
) -> f64 {
    let offset = runs
        .get(
            runs.partition_point(|run| run.start <= cluster)
                .saturating_sub(1),
        )
        .filter(|run| run.start <= cluster && cluster < run.end)
        .and_then(|run| run.baseline_offset)
        .unwrap_or(style.baseline_offset);
    if offset.is_finite() { offset } else { 0. }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextLine {
    pub start: usize,
    pub end: usize,
    pub width: f64,
    pub y: f64,
    pub height: f64,
    /// Horizontal layout's inline origin, not inferred from glyph bearings.
    #[serde(skip)]
    pub inline_start: Option<f64>,
    /// Distance upward from the bottom of the line box to its baseline.
    #[serde(skip)]
    pub baseline_offset: Option<f64>,
}

// Only the interactive text-layout query requests line metrics. Persistence,
// layout digests and all other clients retain the original wire representation.
#[cfg(any(test, target_arch = "wasm32"))]
impl super::TextLayout {
    pub(crate) fn query_json(&self) -> serde_json::Result<String> {
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct LineQuery<'a> {
            #[serde(flatten)]
            line: &'a TextLine,
            #[serde(skip_serializing_if = "Option::is_none")]
            inline_start: Option<f64>,
            #[serde(skip_serializing_if = "Option::is_none")]
            baseline_offset: Option<f64>,
        }

        struct Lines<'a>(&'a [TextLine]);
        impl Serialize for Lines<'_> {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.collect_seq(self.0.iter().map(|line| LineQuery {
                    line,
                    inline_start: line.inline_start,
                    baseline_offset: line.baseline_offset,
                }))
            }
        }

        use serde::ser::SerializeStruct;
        let mut bytes = Vec::new();
        let mut serializer = serde_json::Serializer::new(&mut bytes);
        let fields = if self.list_markers.is_empty() { 6 } else { 7 };
        let mut query = serde::Serializer::serialize_struct(&mut serializer, "TextLayout", fields)?;
        query.serialize_field("spans", &self.spans)?;
        query.serialize_field("width", &self.width)?;
        query.serialize_field("height", &self.height)?;
        query.serialize_field("lines", &Lines(&self.lines))?;
        query.serialize_field("glyphs", &self.glyphs)?;
        query.serialize_field("bounds", &self.bounds)?;
        if !self.list_markers.is_empty() {
            query.serialize_field("listMarkers", &self.list_markers)?;
        }
        query.end()?;
        Ok(String::from_utf8(bytes).expect("serde_json emits valid UTF-8"))
    }
}

#[cfg(any(test, target_arch = "wasm32"))]
impl super::Fonts {
    /// Editing needs the same wrap, truncation and alignment as final layout.
    /// The outline pass positions path glyphs, so retain it for those nodes.
    pub(crate) fn editing_layout(
        &self,
        node: &crate::scene::Node,
    ) -> Result<super::TextLayout, String> {
        let output = if node.text_path.is_some() {
            super::OutlineOutput::Geometry
        } else {
            super::OutlineOutput::None
        };
        self.node_outline_layout(node, super::node_wrap_limit(node), output)
    }
}
