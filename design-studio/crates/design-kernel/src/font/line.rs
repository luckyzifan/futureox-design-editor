use serde::Serialize;

impl super::Fonts {
    // Fixed single-line Sketch paragraphs carried in a FIG keep their
    // authored advance. These faces use a pixel-aligned one-em baseline
    // in document coordinates, before any camera or layer transform.
    pub(super) fn figma_em_baseline(
        &self,
        style: &super::TextStyle,
        glyphs: &[super::Glyph],
        size: f64,
        text: &str,
        height: f64,
    ) -> bool {
        if size < 1.
            || !self.default_is_noto_sans_sc
            || !self.default_is_variable
            || style.line_box_baseline != "figma-pixel-leading"
            || style.writing_mode != "horizontal"
            || glyphs.is_empty()
            || !glyphs.iter().all(|g| {
                g.font_id == "default"
                    && g.weight == style.weight
                    && g.size == size
                    && g.vars.is_empty()
            })
        {
            return false;
        }
        let han = text.chars().all(|c| matches!(c, '\u{4e00}'..='\u{9fff}'));
        if style.font_id == "default" {
            return style.weight == 900.
                && (han || text.bytes().all(|b| b.is_ascii_digit() || b == b','));
        }
        // Barlow supplies the paragraph metrics even when every Han glyph
        // comes from the variable fallback. Do not recenter the line using
        // the fallback's taller ascent and descent.
        han && style.weight == 500.
            && self.face(&style.font_id, style.weight).is_ok_and(|font| {
                let face = font.borrow_face();
                let em = f64::from(face.units_per_em());
                let natural =
                    (f64::from(face.ascender()) - f64::from(face.descender())) * size / em;
                f64::from(face.ascender()) == em
                    && (natural - height).abs() < 1e-4
                    && ttf_parser::Face::parse(face.bytes(), face.face_index()).is_ok_and(|raw| {
                        super::face_name_value(&raw, &[ttf_parser::name_id::POST_SCRIPT_NAME])
                            .as_deref()
                            == Some("Barlow-Medium")
                    })
            })
    }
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
