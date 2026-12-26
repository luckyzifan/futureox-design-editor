use super::*;

#[test]
fn image_payloads_move_out_of_the_archive_without_copying() {
    let data = vec![37; 1024 * 1024];
    let original = data.as_ptr();
    let images = take_archive_images(BTreeMap::from([
        ("canvas.fig".into(), vec![1]),
        ("images/asset".into(), data),
        ("meta.json".into(), vec![2]),
    ]));
    assert_eq!(images.len(), 1);
    assert_eq!(images["asset"].as_ptr(), original);
    assert!(images["asset"].iter().all(|byte| *byte == 37));
}

// -----------------------------------------------------------------
// test kiwi writer — mirrors the reader so fixtures round-trip through
// the exact wire format (including the rotated varfloat)
// -----------------------------------------------------------------
mod kiwi_write {
    use super::*;

    pub struct W(pub Vec<u8>);
    impl W {
        pub fn byte(&mut self, b: u8) {
            self.0.push(b);
        }
        pub fn uint(&mut self, mut v: u64) {
            loop {
                let b = (v & 0x7f) as u8;
                v >>= 7;
                if v == 0 {
                    self.byte(b);
                    return;
                }
                self.byte(b | 0x80);
            }
        }
        pub fn int(&mut self, v: i64) {
            self.uint(((v << 1) ^ (v >> 63)) as u64);
        }
        pub fn float(&mut self, v: f64) {
            let bits = (v as f32).to_bits();
            if bits == 0 {
                self.byte(0);
                return;
            }
            let rotated = bits.rotate_left(9);
            if rotated & 0xff == 0 {
                // kiwi's lossy escape: a zero low byte decodes back as 0.0
                self.byte(0);
                return;
            }
            self.byte((rotated & 0xff) as u8);
            self.byte(((rotated >> 8) & 0xff) as u8);
            self.byte(((rotated >> 16) & 0xff) as u8);
            self.byte(((rotated >> 24) & 0xff) as u8);
        }
        pub fn string(&mut self, s: &str) {
            self.0.extend_from_slice(s.as_bytes());
            self.byte(0);
        }
    }

    /// minimal fig schema description: (name, kind, fields[(name, type,
    /// array, ordinal)]); builtin ids -1..-8 as in the reader
    pub type Schema = Vec<(&'static str, u8, Vec<(&'static str, i64, bool, u64)>)>;

    fn write_schema(schema: &Schema) -> Vec<u8> {
        let mut w = W(Vec::new());
        w.uint(schema.len() as u64);
        for (name, kind, fields) in schema {
            w.string(name);
            w.byte(*kind);
            w.uint(fields.len() as u64);
            for (fname, ty, arr, ord) in fields {
                w.string(fname);
                w.int(*ty);
                w.byte(u8::from(*arr));
                w.uint(*ord);
            }
        }
        w.0
    }

    fn field(schema: &Schema, type_id: i64, name: &str) -> (i64, bool, u64) {
        let (.., fields) = &schema[type_id as usize];
        let f = fields
            .iter()
            .find(|f| f.0 == name)
            .expect("field in test schema");
        (f.1, f.2, f.3)
    }

    fn write_value(w: &mut W, schema: &Schema, type_id: i64, array: bool, v: &Value) {
        if array {
            let items = v.as_array().expect("array value");
            w.uint(items.len() as u64);
            for item in items {
                write_value(w, schema, type_id, false, item);
            }
            return;
        }
        if type_id < 0 {
            match -type_id {
                1 => w.byte(v.as_bool().unwrap_or(false) as u8),
                2 => w.byte(v.as_u64().unwrap_or(0) as u8),
                3 => w.int(v.as_i64().unwrap_or(0)),
                4 => w.uint(v.as_u64().unwrap_or(0)),
                5 => w.float(f64_value(v).unwrap_or(0.)),
                6 => w.string(v.as_str().unwrap_or("")),
                7 => w.int(v.as_i64().unwrap_or(0)),
                8 => w.uint(v.as_u64().unwrap_or(0)),
                _ => panic!("bad builtin"),
            }
            return;
        }
        let (tname, kind, fields) = &schema[type_id as usize];
        let _ = tname;
        match kind {
            0 => {
                // enum: value name → ordinal
                let name = v.as_str().unwrap_or("");
                let ord = fields
                    .iter()
                    .find(|f| f.0 == name)
                    .map(|f| f.3)
                    .unwrap_or_else(|| panic!("enum member {name}"));
                w.uint(ord);
            }
            1 => {
                // struct: every field in ordinal order (test data must
                // carry them all; helper `full` fills the gaps)
                let mut ordered: Vec<&(&str, i64, bool, u64)> = fields.iter().collect();
                ordered.sort_by_key(|f| f.3);
                for f in ordered {
                    let value = v.get(f.0).cloned().unwrap_or(match -f.1 {
                        1 => Value::Bool(false),
                        2 | 3 | 4 | 7 | 8 => Value::from(0),
                        5 => Value::from(0.),
                        _ => Value::from(""),
                    });
                    write_value(w, schema, f.1, f.2, &value);
                }
            }
            _ => {
                // message: present fields by ordinal, then 0
                let mut present: Vec<&(&str, i64, bool, u64)> =
                    fields.iter().filter(|f| v.get(f.0).is_some()).collect();
                present.sort_by_key(|f| f.3);
                for f in present {
                    w.uint(f.3);
                    write_value(w, schema, f.1, f.2, v.get(f.0).unwrap());
                }
                w.uint(0);
            }
        }
    }

    pub fn canvas_with(schema: &Schema, root: &Value) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(b"fig-kiwi");
        out.extend_from_slice(&48u32.to_le_bytes());
        let schema_bytes = write_schema(schema);
        let deflated = miniz_oxide::deflate::compress_to_vec(&schema_bytes, 5);
        out.extend_from_slice(&(deflated.len() as u32).to_le_bytes());
        out.extend_from_slice(&deflated);
        // the data segment is the root Message: nodeChanges by ordinal, 0
        let mut w = W(Vec::new());
        let message_id = schema.len() as i64 - 1;
        let (id, arr, ord) = field(schema, message_id, "nodeChanges");
        assert!(arr, "nodeChanges is an array field");
        w.uint(ord);
        write_value(&mut w, schema, id, true, root.get("nodeChanges").unwrap());
        w.uint(0);
        let deflated = miniz_oxide::deflate::compress_to_vec(&w.0, 5);
        out.extend_from_slice(&(deflated.len() as u32).to_le_bytes());
        out.extend_from_slice(&deflated);
        out
    }

    /// NodeChange field tuples used by the test schema, (name, type,
    /// array, ordinal); ids refer into `test_schema`.
    pub fn nc(name: &'static str, ty: i64, arr: bool, ord: u64) -> (&'static str, i64, bool, u64) {
        (name, ty, arr, ord)
    }

    /// The root Message must be the LAST type in the schema (the reader
    /// locates it by name; index-independence asserted by decode).
    pub fn test_schema(nc_fields: Vec<(&'static str, i64, bool, u64)>) -> Schema {
        vec![
            (
                "Phase",
                0,
                vec![
                    ("CREATED", 0, false, 0),
                    ("REMOVED", 0, false, 1),
                    ("UPDATED", 0, false, 2),
                ],
            ), // 0
            (
                "NodeType",
                0,
                vec![
                    ("DOCUMENT", 0, false, 0),
                    ("CANVAS", 0, false, 1),
                    ("FRAME", 0, false, 2),
                    ("GROUP", 0, false, 3),
                    ("VECTOR", 0, false, 4),
                    ("ELLIPSE", 0, false, 5),
                    ("RECTANGLE", 0, false, 6),
                    ("ROUNDED_RECTANGLE", 0, false, 7),
                    ("REGULAR_POLYGON", 0, false, 8),
                    ("STAR", 0, false, 9),
                    ("TEXT", 0, false, 10),
                    ("SLICE", 0, false, 11),
                    ("SYMBOL", 0, false, 12),
                    ("INSTANCE", 0, false, 13),
                    ("BOOLEAN_OPERATION", 0, false, 14),
                    ("STICKY", 0, false, 15),
                    ("SECTION", 0, false, 16),
                    ("WIDGET", 0, false, 17),
                    ("CODE_BLOCK", 0, false, 18),
                    ("CONNECTOR", 0, false, 19),
                    ("TABLE", 0, false, 20),
                    ("TABLE_CELL", 0, false, 21),
                    ("SHAPE_WITH_TEXT", 0, false, 22),
                    ("STAMP", 0, false, 23),
                ],
            ), // 1
            (
                "GUID",
                1,
                vec![("sessionID", -4, false, 0), ("localID", -4, false, 1)],
            ), // 2
            ("Vector", 1, vec![("x", -5, false, 0), ("y", -5, false, 1)]), // 3
            (
                "Color",
                1,
                vec![
                    ("r", -5, false, 0),
                    ("g", -5, false, 1),
                    ("b", -5, false, 2),
                    ("a", -5, false, 3),
                ],
            ), // 4
            (
                "Matrix",
                1,
                vec![
                    ("m00", -5, false, 0),
                    ("m01", -5, false, 1),
                    ("m02", -5, false, 2),
                    ("m10", -5, false, 3),
                    ("m11", -5, false, 4),
                    ("m12", -5, false, 5),
                ],
            ), // 5
            (
                "Paint",
                2,
                vec![
                    ("type", 7, false, 1),
                    ("color", 4, false, 2),
                    ("opacity", -5, false, 3),
                    ("visible", -1, false, 4),
                    ("blendMode", 8, false, 5),
                    ("transform", 5, false, 6),
                    ("image", 51, false, 7),
                    ("imageScaleMode", 52, false, 8),
                    ("paintFilter", 61, false, 14),
                    ("spacing", -5, false, 27),
                    ("patternTileType", 59, false, 28),
                    ("horizontalAlignment", 60, false, 29),
                    ("verticalAlignment", 60, false, 30),
                ],
            ), // 6
            (
                "PaintType",
                0,
                vec![
                    ("SOLID", 0, false, 0),
                    ("GRADIENT_LINEAR", 0, false, 1),
                    ("IMAGE", 0, false, 2),
                    ("EMOJI", 0, false, 3),
                ],
            ), // 7
            (
                "BlendMode",
                0,
                vec![("NORMAL", 0, false, 0), ("MULTIPLY", 0, false, 1)],
            ), // 8
            (
                "Effect",
                2,
                vec![
                    ("type", 10, false, 1),
                    ("color", 4, false, 2),
                    ("offset", 3, false, 3),
                    ("radius", -5, false, 4),
                    ("visible", -1, false, 5),
                    ("spread", -5, false, 6),
                    ("blendMode", 8, false, 7),
                    ("showShadowBehindNode", -1, false, 8),
                    // Test-schema names only. A real file's ordinals stay in its
                    // embedded schema; the importer reads these field names.
                    ("blurType", -6, false, 40),
                    ("blurOpType", -6, false, 41),
                    ("startRadius", -5, false, 42),
                    ("startOffset", 3, false, 43),
                    ("endOffset", 3, false, 44),
                ],
            ), // 9
            (
                "EffectType",
                0,
                vec![
                    ("DROP_SHADOW", 0, false, 0),
                    ("INNER_SHADOW", 0, false, 1),
                    ("FOREGROUND_BLUR", 0, false, 2),
                    ("BACKGROUND_BLUR", 0, false, 3),
                    ("LAYER_BLUR", 0, false, 4),
                ],
            ), // 10
            (
                "StrokeCap",
                0,
                vec![
                    ("NONE", 0, false, 0),
                    ("ROUND", 0, false, 1),
                    ("SQUARE", 0, false, 2),
                    ("ARROW_LINES", 0, false, 3),
                    ("WASHI_TAPE_1", 0, false, 8),
                    ("LINE_ARROW", 0, false, 9),
                    ("TRIANGLE_ARROW", 0, false, 10),
                    ("TRIANGLE_OPEN", 0, false, 11),
                    ("DIAMOND_OPEN", 0, false, 12),
                    ("CIRCLE_OPEN", 0, false, 13),
                    ("SQUARE_FILLED", 0, false, 14),
                    ("BAR", 0, false, 15),
                ],
            ), // 11
            (
                "StrokeJoin",
                0,
                vec![
                    ("MITER", 0, false, 0),
                    ("BEVEL", 0, false, 1),
                    ("ROUND", 0, false, 2),
                ],
            ), // 12
            (
                "TextDecoration",
                0,
                vec![
                    ("NONE", 0, false, 0),
                    ("UNDERLINE", 0, false, 1),
                    ("STRIKETHROUGH", 0, false, 2),
                ],
            ), // 13
            (
                "TextCase",
                0,
                vec![
                    ("ORIGINAL", 0, false, 0),
                    ("UPPER", 0, false, 1),
                    ("LOWER", 0, false, 2),
                ],
            ), // 14
            (
                "TextAlignHorizontal",
                0,
                vec![
                    ("LEFT", 0, false, 0),
                    ("CENTER", 0, false, 1),
                    ("RIGHT", 0, false, 2),
                    ("JUSTIFIED", 0, false, 3),
                ],
            ), // 15
            (
                "NumberUnits",
                0,
                vec![
                    ("RAW", 0, false, 0),
                    ("PIXELS", 0, false, 1),
                    ("PERCENT", 0, false, 2),
                ],
            ), // 16
            (
                "Number",
                1,
                vec![("value", -5, false, 0), ("units", 16, false, 1)],
            ), // 17
            (
                "FontName",
                1,
                vec![
                    ("family", -6, false, 0),
                    ("style", -6, false, 1),
                    ("postscript", -6, false, 2),
                ],
            ), // 18
            (
                "TextData",
                2,
                vec![
                    ("characters", -6, false, 1),
                    ("characterStyleIDs", -4, true, 2),
                    ("styleOverrideTable", 20, true, 3),
                ],
            ), // 19
            // 20: NodeChange (partial, test subset) — augmented by caller
            ("NodeChange", 2, {
                let mut fields = vec![
                    nc("guid", 2, false, 1),
                    nc("phase", 0, false, 2),
                    nc("parentIndex", 21, false, 3),
                    nc("type", 1, false, 4),
                    nc("name", -6, false, 5),
                    nc("visible", -1, false, 6),
                    nc("opacity", -5, false, 7),
                    nc("size", 3, false, 8),
                    nc("transform", 5, false, 9),
                    nc("fillPaints", 6, true, 10),
                    nc("strokePaints", 6, true, 11),
                    nc("effects", 9, true, 12),
                    nc("mask", -1, false, 13),
                    nc("internalOnly", -1, false, 14),
                    nc("cornerRadius", -5, false, 15),
                    nc("rectangleTopLeftCornerRadius", -5, false, 16),
                    nc("rectangleTopRightCornerRadius", -5, false, 17),
                    nc("rectangleBottomRightCornerRadius", -5, false, 18),
                    nc("rectangleBottomLeftCornerRadius", -5, false, 19),
                    nc("cornerSmoothing", -5, false, 20),
                    nc("strokeWeight", -5, false, 21),
                    nc("strokeAlign", 22, false, 22),
                    nc("strokeCap", 11, false, 23),
                    nc("strokeJoin", 12, false, 24),
                    nc("dashPattern", -5, true, 25),
                    nc("borderStrokeWeightsIndependent", -1, false, 26),
                    nc("borderTopWeight", -5, false, 27),
                    nc("borderRightWeight", -5, false, 28),
                    nc("borderBottomWeight", -5, false, 29),
                    nc("borderLeftWeight", -5, false, 30),
                    nc("textData", 19, false, 31),
                    nc("fontSize", -5, false, 32),
                    nc("fontName", 18, false, 33),
                    nc("lineHeight", 17, false, 34),
                    nc("letterSpacing", 17, false, 35),
                    nc("textCase", 14, false, 36),
                    nc("textAlignHorizontal", 15, false, 37),
                    nc("textAlignVertical", 23, false, 38),
                    nc("textDecoration", 13, false, 39),
                    nc("paragraphSpacing", -5, false, 40),
                    nc("paragraphIndent", -5, false, 41),
                    nc("count", -4, false, 42),
                    nc("starInnerScale", -5, false, 43),
                    nc("booleanOperation", 24, false, 44),
                    nc("symbolData", 25, false, 45),
                    nc("maskType", 26, false, 46),
                    nc("frameMaskDisabled", -1, false, 47),
                    nc("backgroundColor", 4, false, 48),
                    nc("prototypeInteractions", 27, true, 49),
                    nc("styleID", -4, false, 50),
                    nc("overrideKey", 2, false, 51),
                    nc("guidPath", 28, false, 52),
                    nc("fillPaintsText", 6, true, 53),
                    // layout / constraints
                    nc("stackMode", 29, false, 60),
                    nc("stackSpacing", -5, false, 61),
                    nc("stackCounterSpacing", -5, false, 62),
                    nc("stackHorizontalPadding", -5, false, 63),
                    nc("stackVerticalPadding", -5, false, 64),
                    nc("stackPaddingRight", -5, false, 65),
                    nc("stackPaddingBottom", -5, false, 66),
                    nc("stackPadding", -5, false, 67),
                    nc("stackWrap", 30, false, 68),
                    nc("stackPrimaryAlignItems", 31, false, 69),
                    nc("stackCounterAlignItems", 32, false, 70),
                    nc("stackPrimarySizing", 33, false, 71),
                    nc("stackCounterSizing", 33, false, 72),
                    nc("stackPositioning", 34, false, 73),
                    nc("stackChildPrimaryGrow", -5, false, 74),
                    nc("stackChildAlignSelf", 43, false, 75),
                    nc("stackReverseZIndex", -1, false, 76),
                    nc("stackCounterAlign", 43, false, 77),
                    nc("stackJustify", 31, false, 78),
                    nc("stackAlign", 32, false, 79),
                    nc("stackWidth", 33, false, 80),
                    nc("stackHeight", 33, false, 81),
                    nc("stackCounterAlignContent", 35, false, 82),
                    nc("minSize", 36, false, 83),
                    nc("maxSize", 36, false, 84),
                    nc("horizontalConstraint", 37, false, 85),
                    nc("verticalConstraint", 37, false, 86),
                    // whiteboard / connector / table / component payloads
                    nc("shapeWithTextType", 44, false, 90),
                    nc("codeBlockLanguage", 45, false, 91),
                    nc("connectorStart", 46, false, 92),
                    nc("connectorEnd", 46, false, 93),
                    nc("connectorLineStyle", 48, false, 94),
                    nc("tableRowHeights", 50, false, 95),
                    nc("tableColumnWidths", 50, false, 96),
                    nc("componentKey", -6, false, 97),
                    nc("componentPropDefs", 55, true, 98),
                    nc("componentPropAssignments", 56, true, 99),
                    nc("toggledOnOTFeatures", 57, true, 100),
                    nc("toggledOffOTFeatures", 57, true, 101),
                    nc("fontVariations", 58, true, 102),
                ];
                fields.extend(nc_fields);
                fields
            }),
            (
                "ParentIndex",
                1,
                vec![("guid", 2, false, 0), ("position", -6, false, 1)],
            ), // 21
            (
                "StrokeAlign",
                0,
                vec![
                    ("CENTER", 0, false, 0),
                    ("INSIDE", 0, false, 1),
                    ("OUTSIDE", 0, false, 2),
                ],
            ), // 22
            (
                "TextAlignVertical",
                0,
                vec![
                    ("TOP", 0, false, 0),
                    ("CENTER", 0, false, 1),
                    ("BOTTOM", 0, false, 2),
                ],
            ), // 23
            (
                "BooleanOperation",
                0,
                vec![
                    ("UNION", 0, false, 0),
                    ("INTERSECT", 0, false, 1),
                    ("SUBTRACT", 0, false, 2),
                    ("XOR", 0, false, 3),
                ],
            ), // 24
            (
                "SymbolData",
                2,
                vec![("symbolID", 2, false, 1), ("symbolOverrides", 20, true, 2)],
            ), // 25
            (
                "MaskType",
                0,
                vec![
                    ("ALPHA", 0, false, 0),
                    ("OUTLINE", 0, false, 1),
                    ("LUMINANCE", 0, false, 2),
                ],
            ), // 26
            (
                "PrototypeInteraction",
                2,
                vec![
                    ("event", 38, false, 1),
                    ("actions", 39, true, 2),
                    ("isDeleted", -1, false, 3),
                ],
            ), // 27
            ("GUIDPath", 2, vec![("guids", 2, true, 1)]), // 28
            (
                "StackMode",
                0,
                vec![
                    ("NONE", 0, false, 0),
                    ("HORIZONTAL", 0, false, 1),
                    ("VERTICAL", 0, false, 2),
                    ("GRID", 0, false, 3),
                ],
            ), // 29
            (
                "StackWrap",
                0,
                vec![("NO_WRAP", 0, false, 0), ("WRAP", 0, false, 1)],
            ), // 30
            (
                "StackJustify",
                0,
                vec![
                    ("MIN", 0, false, 0),
                    ("CENTER", 0, false, 1),
                    ("MAX", 0, false, 2),
                    ("SPACE_BETWEEN", 0, false, 3),
                    ("SPACE_EVENLY", 0, false, 4),
                    ("SPACE_AROUND", 0, false, 5),
                ],
            ), // 31
            (
                "StackAlign",
                0,
                vec![
                    ("MIN", 0, false, 0),
                    ("CENTER", 0, false, 1),
                    ("MAX", 0, false, 2),
                    ("BASELINE", 0, false, 3),
                ],
            ), // 32
            (
                "StackSize",
                0,
                vec![
                    ("FIXED", 0, false, 0),
                    ("RESIZE_TO_FIT", 0, false, 1),
                    ("RESIZE_TO_FIT_WITH_IMPLICIT_SIZE", 0, false, 2),
                ],
            ), // 33
            (
                "StackPositioning",
                0,
                vec![("AUTO", 0, false, 0), ("ABSOLUTE", 0, false, 1)],
            ), // 34
            (
                "StackCounterAlignContent",
                0,
                vec![("AUTO", 0, false, 0), ("SPACE_BETWEEN", 0, false, 1)],
            ), // 35
            ("OptionalVector", 2, vec![("value", 3, false, 1)]), // 36
            (
                "ConstraintType",
                0,
                vec![
                    ("MIN", 0, false, 0),
                    ("CENTER", 0, false, 1),
                    ("MAX", 0, false, 2),
                    ("STRETCH", 0, false, 3),
                    ("SCALE", 0, false, 4),
                    ("FIXED_MIN", 0, false, 5),
                ],
            ), // 37
            ("PrototypeEvent", 2, vec![("interactionType", 40, false, 1)]), // 38
            (
                "PrototypeAction",
                2,
                vec![
                    ("transitionNodeID", 2, false, 1),
                    ("transitionType", 41, false, 2),
                    ("transitionDuration", -5, false, 3),
                    ("navigationType", 42, false, 4),
                ],
            ), // 39
            (
                "InteractionType",
                0,
                vec![("ON_CLICK", 0, false, 0), ("MOUSE_ENTER", 0, false, 1)],
            ), // 40
            (
                "TransitionType",
                0,
                vec![
                    ("INSTANT_TRANSITION", 0, false, 0),
                    ("DISSOLVE", 0, false, 1),
                ],
            ), // 41
            (
                "NavigationType",
                0,
                vec![("NAVIGATE", 0, false, 0), ("OVERLAY", 0, false, 1)],
            ), // 42
            (
                "StackCounterAlign",
                0,
                vec![
                    ("MIN", 0, false, 0),
                    ("CENTER", 0, false, 1),
                    ("MAX", 0, false, 2),
                    ("STRETCH", 0, false, 3),
                    ("AUTO", 0, false, 4),
                    ("BASELINE", 0, false, 5),
                ],
            ), // 43
            (
                "ShapeWithTextType",
                0,
                vec![
                    ("SQUARE", 0, false, 0),
                    ("ELLIPSE", 0, false, 1),
                    ("DIAMOND", 0, false, 2),
                    ("TRIANGLE_UP", 0, false, 3),
                    ("TRIANGLE_DOWN", 0, false, 4),
                    ("ROUNDED_RECTANGLE", 0, false, 5),
                    ("PARALLELOGRAM_RIGHT", 0, false, 6),
                    ("STAR_UNKNOWN_FUTURE_SHAPE", 0, false, 7),
                ],
            ), // 45
            (
                "CodeBlockLanguage",
                0,
                vec![
                    ("JAVASCRIPT", 0, false, 0),
                    ("TYPESCRIPT", 0, false, 1),
                    ("JSON", 0, false, 2),
                    ("PYTHON", 0, false, 3),
                    ("CPP", 0, false, 4),
                    ("RUST", 0, false, 5),
                    ("PLAINTEXT", 0, false, 6),
                ],
            ), // 46
            (
                "ConnectorEndpoint",
                2,
                vec![
                    ("endpointNodeID", 2, false, 1),
                    ("position", 3, false, 2),
                    ("magnet", 47, false, 3),
                ],
            ), // 46
            (
                "ConnectorMagnet",
                0,
                vec![
                    ("NONE", 0, false, 0),
                    ("AUTO", 0, false, 1),
                    ("TOP", 0, false, 2),
                    ("RIGHT", 0, false, 3),
                ],
            ), // 47
            (
                "ConnectorLineStyle",
                0,
                vec![
                    ("ELBOWED", 0, false, 0),
                    ("STRAIGHT", 0, false, 1),
                    ("CURVED", 0, false, 2),
                ],
            ), // 48
            (
                "TableRowColumnSizeMapEntry",
                1,
                vec![("id", 2, false, 0), ("size", -5, false, 1)],
            ), // 49
            ("TableRowColumnSizeMap", 2, vec![("entries", 49, true, 1)]), // 50
            ("ImageRef", 2, vec![("dataRef", -6, false, 1)]), // 51
            (
                "ScaleMode",
                0,
                vec![
                    ("FILL", 0, false, 0),
                    ("FIT", 0, false, 1),
                    ("TILE", 0, false, 2),
                    ("CROP", 0, false, 3),
                ],
            ), // 52
            (
                "ComponentPropType",
                0,
                vec![
                    ("BOOL", 0, false, 0),
                    ("TEXT", 0, false, 1),
                    ("COLOR", 0, false, 2),
                    ("INSTANCE_SWAP", 0, false, 3),
                ],
            ), // 53
            (
                "ComponentPropValue",
                2,
                vec![("boolValue", -1, false, 1), ("textValue", 19, false, 2)],
            ), // 54
            (
                "ComponentPropDef",
                2,
                vec![
                    ("id", 2, false, 1),
                    ("name", -6, false, 2),
                    ("type", 53, false, 3),
                    ("initialValue", 54, false, 4),
                    ("isDeleted", -1, false, 5),
                ],
            ), // 55
            (
                "ComponentPropAssignment",
                2,
                vec![("defID", 2, false, 1), ("value", 54, false, 2)],
            ), // 56
            (
                "OpenTypeFeature",
                0,
                vec![
                    ("LIGA", 0, false, 0),
                    ("CALT", 0, false, 1),
                    ("DLIG", 0, false, 2),
                ],
            ), // 57
            (
                "FontVariation",
                1,
                vec![
                    ("axisTag", -4, false, 0),
                    ("axisName", -6, false, 1),
                    ("value", -5, false, 2),
                ],
            ), // 58
            (
                "PatternTileType",
                0,
                vec![
                    ("RECTANGULAR", 0, false, 0),
                    ("HORIZONTAL_HEXAGONAL", 0, false, 1),
                    ("VERTICAL_HEXAGONAL", 0, false, 2),
                ],
            ), // 59
            (
                "PatternAlignment",
                0,
                vec![
                    ("START", 0, false, 0),
                    ("CENTER", 0, false, 1),
                    ("END", 0, false, 2),
                ],
            ), // 60
            (
                "PaintFilterMessage",
                2,
                vec![
                    ("tint", -5, false, 1),
                    ("shadows", -5, false, 2),
                    ("highlights", -5, false, 3),
                    ("detail", -5, false, 4),
                    ("exposure", -5, false, 5),
                    ("vignette", -5, false, 6),
                    ("temperature", -5, false, 7),
                    ("vibrance", -5, false, 8),
                    ("contrast", -5, false, 9),
                    ("brightness", -5, false, 10),
                ],
            ), // 61
            ("Message", 2, vec![("nodeChanges", 20, true, 1)]), // 62
        ]
    }

    pub fn import_canvas(bytes: &[u8]) -> Result<Document, Error> {
        let tree = decode_canvas(bytes)?;
        document_from_canvas(&tree, BTreeMap::new(), Vec::new())
    }
}

mod conversion_tests {
    use super::kiwi_write::{canvas_with, import_canvas, test_schema};
    use super::*;
    use serde_json::json;

    fn guid(s: u64, l: u64) -> Value {
        json!({"sessionID": s, "localID": l})
    }

    fn base_change(fig_type: &str, session: u64, local: u64) -> Value {
        json!({
            "guid": guid(session, local),
            "phase": "CREATED",
            "type": fig_type,
            "name": format!("{fig_type}-{local}"),
            "parentIndex": {"guid": guid(0, 1), "position": "!"},
        })
    }

    fn doc_with(changes: Vec<Value>) -> Result<Document, Error> {
        let schema = test_schema(Vec::new());
        let canvas = canvas_with(&schema, &json!({"nodeChanges": changes}));
        import_canvas(&canvas)
    }

    #[test]
    fn malformed_vector_payload_rejects_the_import() {
        let mut changes = canvas_only();
        let mut vector = base_change("VECTOR", 1, 2);
        vector["vectorData"] = json!({"vectorNetworkBlob": 0});
        changes.push(vector);
        let result = document_from_canvas(
            &json!({"nodeChanges": changes}),
            BTreeMap::new(),
            vec![Vec::new()],
        );
        assert!(matches!(result, Err(Error::Malformed(_))));
    }

    fn canvas_only() -> Vec<Value> {
        vec![json!({
            "guid": guid(0, 1),
            "phase": "CREATED",
            "type": "CANVAS",
            "name": "Page 1",
            "parentIndex": {"guid": guid(0, 0), "position": ""},
        })]
    }

    fn node_of(doc: &Document, session: u64, local: u64) -> &Node {
        doc.nodes
            .get(&format!("fig-{session}-{local}"))
            .unwrap_or_else(|| panic!("node fig-{session}-{local} present"))
    }

    fn source_note<'a>(doc: &'a Document, node: &Node, key: &str) -> Option<&'a str> {
        doc.design_system
            .as_ref()?
            .sketch_containers
            .get("nodeMetadata")?
            .get(&node.id)?
            .get("bindings")?
            .get(key)?
            .as_str()
    }

    // ---------------- unknown node types ----------------

    #[test]
    fn unknown_node_type_is_rejected_by_name() {
        let mut changes = canvas_only();
        changes.push(base_change("FUTURE_UNKNOWN_NODE_XYZ", 1, 10));
        let err = document_from_canvas(&json!({"nodeChanges": changes}), BTreeMap::new(), vec![])
            .unwrap_err();
        match &err {
            Error::Unsupported(msg) => assert!(
                msg.contains("FUTURE_UNKNOWN_NODE_XYZ"),
                "error must name the unknown type: {msg}"
            ),
            other => panic!("expected Unsupported, got {other:?}"),
        }
        // Known v106 node types (e.g. WIDGET) degrade cleanly instead of rejecting the file.
        let mut widget_changes = canvas_only();
        widget_changes.push(base_change("WIDGET", 1, 10));
        let doc = doc_with(widget_changes).unwrap();
        assert_eq!(node_of(&doc, 1, 10).kind, "frame");
    }

    #[test]
    fn known_types_map_explicitly_and_documents_are_skipped() {
        let mut changes = vec![json!({
            "guid": guid(0, 0), "phase": "CREATED", "type": "DOCUMENT",
        })];
        changes.extend(canvas_only());
        for (i, t) in ["FRAME", "VECTOR", "TEXT", "SLICE", "SECTION"]
            .iter()
            .enumerate()
        {
            let mut c = base_change(t, 1, 10 + i as u64);
            c["parentIndex"] = json!({"guid": guid(0, 1), "position": "!"});
            changes.push(c);
        }
        let doc = doc_with(changes).unwrap();
        assert_eq!(node_of(&doc, 1, 10).kind, "frame");
        assert_eq!(node_of(&doc, 1, 11).kind, "vector");
        assert_eq!(node_of(&doc, 1, 12).kind, "text");
        assert_eq!(node_of(&doc, 1, 13).kind, "slice");
        assert_eq!(node_of(&doc, 1, 14).kind, "section");
        assert!(!doc.nodes.contains_key("fig-0-0"), "DOCUMENT is not a node");
    }

    #[test]
    fn internal_only_records_are_skipped() {
        let mut changes = canvas_only();
        let mut c = base_change("WIDGET", 1, 9);
        c["internalOnly"] = json!(true);
        changes.push(c);
        assert!(doc_with(changes).is_ok());
    }

    // ---------------- autolayout ----------------

    #[test]
    fn vertical_stack_maps_layout_sizing_and_bounds() {
        let mut changes = canvas_only();
        let mut frame = base_change("FRAME", 1, 2);
        frame["size"] = json!({"x": 300, "y": 200});
        frame["stackMode"] = json!("VERTICAL");
        frame["stackSpacing"] = json!(10);
        frame["stackCounterSpacing"] = json!(6);
        frame["stackHorizontalPadding"] = json!(5);
        frame["stackVerticalPadding"] = json!(7);
        frame["stackPaddingRight"] = json!(9);
        frame["stackPaddingBottom"] = json!(11);
        frame["stackWrap"] = json!("WRAP");
        frame["stackPrimaryAlignItems"] = json!("SPACE_BETWEEN");
        frame["stackCounterAlignItems"] = json!("CENTER");
        frame["stackPrimarySizing"] = json!("RESIZE_TO_FIT");
        frame["stackCounterSizing"] = json!("FIXED");
        frame["minSize"] = json!({"value": {"x": 100, "y": 50}});
        frame["maxSize"] = json!({"value": {"x": 800, "y": 600}});
        changes.push(frame);
        let doc = doc_with(changes).unwrap();
        let n = node_of(&doc, 1, 2);
        let layout = n.layout.as_ref().expect("layout");
        assert_eq!(layout.mode, Flow::Vertical);
        assert!((layout.gap - 10.).abs() < 1e-9);
        assert!((layout.line_gap - 6.).abs() < 1e-9);
        // padding = [top, right, bottom, left]
        assert_eq!(layout.padding, [7., 9., 11., 5.]);
        assert!(layout.wrap);
        assert_eq!(layout.justify, Align::SpaceBetween);
        assert_eq!(layout.align, Align::UnsafeCenter);
        let sizing = n.sizing.as_ref().expect("sizing");
        // vertical stack: width = counter (fixed), height = primary (hug)
        assert_eq!(sizing.width, SizeMode::Fixed);
        assert_eq!(sizing.height, SizeMode::Hug);
        assert!((sizing.min_width - 100.).abs() < 1e-9);
        assert!((sizing.min_height - 50.).abs() < 1e-9);
        assert!((sizing.max_width - 800.).abs() < 1e-9);
        assert!((sizing.max_height - 600.).abs() < 1e-9);
    }

    #[test]
    fn unbounded_maximum_uses_the_editable_ceiling_and_keeps_the_sentinel() {
        let mut changes = canvas_only();
        let mut frame = base_change("FRAME", 1, 2);
        frame["maxSize"] = json!({"value": {"x": 880.0, "y": "+Infinity"}});
        changes.push(frame);
        let doc = doc_with(changes).unwrap();
        let sizing = node_of(&doc, 1, 2).sizing.as_ref().unwrap();
        assert!((sizing.max_width - 880.).abs() < 1e-9);
        assert!((sizing.max_height - 1e7).abs() < 1e-6);
        let note = source_note(&doc, node_of(&doc, 1, 2), "figUntranslated").unwrap();
        assert!(note.contains("maxSize=880,+Infinity"), "{note}");
        let mut zero = canvas_only();
        let mut frame = base_change("FRAME", 1, 2);
        frame["minSize"] = json!({"value": {"x": 0.0, "y": 24.0}});
        zero.push(frame);
        let doc = doc_with(zero).unwrap();
        let sizing = node_of(&doc, 1, 2).sizing.as_ref().unwrap();
        assert!((sizing.min_width - 0.01).abs() < 1e-9);
        assert!((sizing.min_height - 24.).abs() < 1e-9);
        let note = source_note(&doc, node_of(&doc, 1, 2), "figUntranslated").unwrap();
        assert!(note.contains("minSize=0,24"), "{note}");
        let mut overlap = canvas_only();
        let mut frame = base_change("FRAME", 1, 2);
        frame["stackMode"] = json!("HORIZONTAL");
        frame["stackSpacing"] = json!(-5.0);
        frame["stackCounterSpacing"] = json!(-2.0);
        overlap.push(frame);
        let doc = doc_with(overlap).unwrap();
        let layout = node_of(&doc, 1, 2).layout.as_ref().unwrap();
        assert!((layout.gap + 5.).abs() < 1e-9);
        assert!((layout.line_gap + 2.).abs() < 1e-9);
        let mut rejected = canvas_only();
        let mut min = base_change("FRAME", 1, 2);
        min["minSize"] = json!({"value": {"x": "+Infinity", "y": 10.0}});
        rejected.push(min);
        assert!(doc_with(rejected).is_err());
    }

    #[test]
    fn space_around_and_space_evenly_map() {
        for (name, align) in [
            ("SPACE_EVENLY", Align::SpaceEvenly),
            ("SPACE_AROUND", Align::SpaceAround),
        ] {
            let mut changes = canvas_only();
            let mut frame = base_change("FRAME", 1, 2);
            frame["stackMode"] = json!("HORIZONTAL");
            frame["stackPrimaryAlignItems"] = json!(name);
            changes.push(frame);
            let doc = doc_with(changes).unwrap();
            assert_eq!(node_of(&doc, 1, 2).layout.as_ref().unwrap().justify, align);
        }
    }

    #[test]
    fn horizontal_stack_primary_axis_is_width() {
        let mut changes = canvas_only();
        let mut frame = base_change("FRAME", 1, 2);
        frame["stackMode"] = json!("HORIZONTAL");
        frame["stackPrimarySizing"] = json!("FIXED");
        frame["stackCounterSizing"] = json!("RESIZE_TO_FIT");
        changes.push(frame);
        let doc = doc_with(changes).unwrap();
        let sizing = node_of(&doc, 1, 2).sizing.as_ref().unwrap();
        assert_eq!(sizing.width, SizeMode::Fixed);
        assert_eq!(sizing.height, SizeMode::Hug);
    }

    #[test]
    fn legacy_non_neutral_stack_fields_reject() {
        // Legacy uniform stackPadding maps cleanly as padding fallback (#2818).
        let mut pad_changes = canvas_only();
        let mut padded = base_change("FRAME", 1, 2);
        padded["stackMode"] = json!("VERTICAL");
        padded["stackPadding"] = json!(5);
        pad_changes.push(padded);
        let doc = doc_with(pad_changes).unwrap();
        assert_eq!(
            node_of(&doc, 1, 2).layout.as_ref().unwrap().padding,
            [5., 5., 5., 5.]
        );

        // Other non-neutral legacy stack fields still reject fail-closed.
        let mut changes = canvas_only();
        let mut frame = base_change("FRAME", 1, 2);
        frame["stackMode"] = json!("VERTICAL");
        frame["stackJustify"] = json!("CENTER");
        changes.push(frame);
        let err = doc_with(changes).unwrap_err();
        assert!(matches!(err, Error::Unsupported(_)), "{err:?}");
    }

    #[test]
    fn legacy_stack_counter_align_maps_to_child_self_alignment() {
        // A layer with its own active layout and legacy stackCounterAlign=CENTER
        // imports even when its parent is not a stack (Carbon/Bootstrap #3658 #3665).
        let mut changes = canvas_only();
        let mut frame = base_change("FRAME", 1, 2);
        frame["stackMode"] = json!("HORIZONTAL");
        frame["stackCounterAlign"] = json!("CENTER");
        changes.push(frame);
        let doc = doc_with(changes).unwrap();
        assert_eq!(
            node_of(&doc, 1, 2)
                .sizing
                .as_ref()
                .and_then(|sizing| sizing.align_self),
            None
        );

        for (source, expected, fill_cross) in [
            ("MIN", Align::Start, false),
            ("CENTER", Align::Center, false),
            ("MAX", Align::End, false),
            ("STRETCH", Align::Stretch, true),
        ] {
            let mut changes = canvas_only();
            let mut frame = base_change("FRAME", 1, 2);
            frame["stackMode"] = json!("HORIZONTAL");
            let mut child = base_change("RECTANGLE", 1, 3);
            child["parentIndex"] = json!({"guid": guid(1, 2), "position": "!"});
            child["stackCounterAlign"] = json!(source);
            changes.extend([frame, child]);
            let doc = doc_with(changes).unwrap();
            let sizing = node_of(&doc, 1, 3).sizing.as_ref().unwrap();
            assert_eq!(sizing.align_self, Some(expected), "{source}");
            assert_eq!(
                sizing.height,
                if fill_cross {
                    SizeMode::Fill
                } else {
                    SizeMode::Fixed
                },
                "{source}"
            );
        }

        // Modern stackChildAlignSelf is authoritative when both generations are present.
        for (modern, expected) in [("AUTO", None), ("MAX", Some(Align::End))] {
            let mut changes = canvas_only();
            let mut frame = base_change("FRAME", 1, 2);
            frame["stackMode"] = json!("HORIZONTAL");
            let mut child = base_change("RECTANGLE", 1, 3);
            child["parentIndex"] = json!({"guid": guid(1, 2), "position": "!"});
            child["stackCounterAlign"] = json!("CENTER");
            child["stackChildAlignSelf"] = json!(modern);
            changes.extend([frame, child]);
            let doc = doc_with(changes).unwrap();
            assert_eq!(
                node_of(&doc, 1, 3)
                    .sizing
                    .as_ref()
                    .and_then(|sizing| sizing.align_self),
                expected,
                "{modern}"
            );
        }

        // Unsupported legacy tokens still fail closed, naming the source field.
        for own_layout in [true, false] {
            let mut changes = canvas_only();
            let mut frame = base_change("FRAME", 1, 2);
            frame["stackMode"] = json!("HORIZONTAL");
            if own_layout {
                frame["stackCounterAlign"] = json!("BASELINE");
                changes.push(frame);
            } else {
                changes.push(frame);
                let mut child = base_change("RECTANGLE", 1, 3);
                child["parentIndex"] = json!({"guid": guid(1, 2), "position": "!"});
                child["stackCounterAlign"] = json!("BASELINE");
                changes.push(child);
            }
            let err = doc_with(changes).unwrap_err().to_string();
            assert!(
                err.contains("stackCounterAlign") && err.contains("BASELINE"),
                "{err}"
            );
        }
    }

    #[test]
    fn grid_stack_mode_rejects_explicitly() {
        let mut changes = canvas_only();
        let mut frame = base_change("FRAME", 1, 2);
        frame["stackMode"] = json!("GRID");
        changes.push(frame);
        let err = doc_with(changes).unwrap_err();
        match err {
            Error::Unsupported(msg) => assert!(msg.contains("GRID"), "{msg}"),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn horizontal_baseline_counter_align_is_editable() {
        let mut changes = canvas_only();
        let mut frame = base_change("FRAME", 1, 2);
        frame["stackMode"] = json!("HORIZONTAL");
        frame["stackCounterAlignItems"] = json!("BASELINE");
        changes.push(frame);
        let doc = doc_with(changes).unwrap();
        assert_eq!(
            node_of(&doc, 1, 2).layout.as_ref().unwrap().align,
            Align::Baseline
        );
        let err = align_of_stack_align("FIRST_BASELINE")
            .unwrap_err()
            .to_string();
        assert!(err.contains("FIRST_BASELINE"), "{err}");
    }

    #[test]
    fn inverted_min_max_bounds_reject() {
        let mut changes = canvas_only();
        let mut frame = base_change("FRAME", 1, 2);
        frame["stackMode"] = json!("VERTICAL");
        frame["minSize"] = json!({"value": {"x": 500, "y": 500}});
        frame["maxSize"] = json!({"value": {"x": 100, "y": 100}});
        changes.push(frame);
        assert!(matches!(doc_with(changes), Err(Error::Unsupported(_))));
    }

    #[test]
    fn child_grow_and_absolute_positioning_map_to_sizing() {
        let mut changes = canvas_only();
        let mut frame = base_change("FRAME", 1, 2);
        frame["size"] = json!({"x": 300, "y": 200});
        frame["stackMode"] = json!("VERTICAL");
        let mut child = base_change("RECTANGLE", 1, 3);
        child["parentIndex"] = json!({"guid": guid(1, 2), "position": "!"});
        child["stackChildPrimaryGrow"] = json!(1);
        child["stackChildAlignSelf"] = json!("STRETCH");
        let mut absolute = base_change("RECTANGLE", 1, 4);
        absolute["parentIndex"] = json!({"guid": guid(1, 2), "position": "\""});
        absolute["stackPositioning"] = json!("ABSOLUTE");
        changes.extend([frame, child, absolute]);
        let doc = doc_with(changes).unwrap();
        let child_sizing = node_of(&doc, 1, 3).sizing.as_ref().unwrap();
        // vertical parent: grow fills the height, STRETCH fills the width
        assert_eq!(child_sizing.height, SizeMode::Fill);
        assert_eq!(child_sizing.width, SizeMode::Fill);
        assert_eq!(child_sizing.align_self, Some(Align::Stretch));
        let abs = node_of(&doc, 1, 4).sizing.as_ref().unwrap();
        assert!(abs.absolute);
        // absolute children are excluded from stack sizing semantics
        assert_eq!(abs.width, SizeMode::Fixed);
        // frame children are ordered by position string
        let f = node_of(&doc, 1, 2);
        assert_eq!(
            f.children,
            vec!["fig-1-3".to_string(), "fig-1-4".to_string()]
        );
    }

    #[test]
    fn stack_reverse_z_index_preserves_flow_and_changes_overlap_color() {
        for reverse in [None, Some(false), Some(true)] {
            let first_on_top = reverse == Some(true);
            let mut changes = canvas_only();
            let mut frame = base_change("FRAME", 1, 2);
            frame["size"] = json!({"x": 200, "y": 100});
            frame["stackMode"] = json!("HORIZONTAL");
            frame["stackSpacing"] = json!(-30);
            frame["stackPrimarySizing"] = json!("FIXED");
            if let Some(reverse) = reverse {
                frame["stackReverseZIndex"] = json!(reverse);
            }
            let mut a = base_change("RECTANGLE", 1, 3);
            a["parentIndex"] = json!({"guid": guid(1, 2), "position": "!"});
            a["size"] = json!({"x": 50, "y": 30});
            a["fillPaints"] = json!([{"type":"SOLID", "color":{"r":0, "g":0, "b":1, "a":1}}]);
            let mut b = base_change("RECTANGLE", 1, 4);
            b["parentIndex"] = json!({"guid": guid(1, 2), "position": "b"});
            b["size"] = json!({"x": 50, "y": 30});
            b["fillPaints"] = json!([{"type":"SOLID", "color":{"r":1, "g":0, "b":0, "a":1}}]);
            changes.extend([frame, a, b]);

            let mut doc = doc_with(changes).unwrap();
            crate::layout::resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
            let f = node_of(&doc, 1, 2);
            let painter = if first_on_top {
                ["fig-1-4", "fig-1-3"]
            } else {
                ["fig-1-3", "fig-1-4"]
            };
            assert_eq!(f.children, painter);
            assert_eq!(node_of(&doc, 1, 3).transform.0[4..6], [0., 0.]);
            assert_eq!(node_of(&doc, 1, 4).transform.0[4..6], [20., 0.]);
            assert_eq!(
                f.layout.as_ref().unwrap().stacking_order,
                first_on_top.then_some(StackingOrder::FirstOnTop)
            );
            assert_eq!(
                source_note(&doc, f, "figStackReverseZIndex"),
                first_on_top.then_some("true")
            );
            if first_on_top {
                assert!(doc.schema_version >= 31);
            }

            let mut engine = crate::Engine::new();
            engine
                .load_document(&serde_json::to_string(&doc).unwrap())
                .unwrap();
            let options = engine
                .parse_options(
                    json!({ "pageId": doc.pages[0].id, "width": 200, "height": 100,
                "view": {"x":0,"y":0,"zoom":1}, "rasterProfile": "figma" }),
                )
                .unwrap();
            let pixels = engine.render(&options).unwrap();
            let offset = (10 * 200 + 40) * 4;
            let expected = if first_on_top {
                [0, 0, 255, 255]
            } else {
                [255, 0, 0, 255]
            };
            assert_eq!(&pixels[offset..offset + 4], &expected);
        }
    }

    #[test]
    fn native_fig_alpha_runs_stop_at_next_visible_mask() {
        for (page, hide_second) in [(true, false), (false, false), (false, true)] {
            let mut changes = canvas_only();
            let parent = if page { guid(0, 1) } else { guid(1, 2) };
            if !page {
                let mut frame = base_change("FRAME", 1, 2);
                frame["size"] = json!({"x": 28, "y": 16});
                frame["fillPaints"] = json!([]);
                frame["frameMaskDisabled"] = json!(true);
                changes.push(frame);
            }
            let rectangle = |id, position, color: [u8; 3]| {
                let mut layer = base_change("RECTANGLE", 1, id);
                layer["parentIndex"] = json!({"guid": parent, "position": position});
                layer["size"] = json!({"x": 28, "y": 16});
                let [r, g, b] = color;
                layer["fillPaints"] = json!([{"type":"SOLID", "color":{"r":r,"g":g,"b":b,"a":1}}]);
                layer
            };
            let mask = |id, position, x, visible| {
                let mut layer = rectangle(id, position, [1, 1, 1]);
                layer["size"] = json!({"x": 8, "y": 8});
                layer["transform"] = json!({"m00":1,"m01":0,"m02":x,"m10":0,"m11":1,"m12":4});
                layer["mask"] = json!(true);
                layer["maskType"] = json!("ALPHA");
                layer["visible"] = json!(visible);
                layer
            };
            changes.extend([
                rectangle(3, "a", [1, 0, 0]),
                mask(4, "b", 8, true),
                rectangle(5, "c", [0, 1, 0]),
                mask(6, "d", 16, !hide_second),
                rectangle(7, "e", [0, 0, 1]),
            ]);
            let doc = doc_with(changes).unwrap();
            let mut engine = crate::Engine::new();
            engine
                .load_document(&serde_json::to_string(&doc).unwrap())
                .unwrap();
            let options = engine
                .parse_options(json!({
                    "pageId": doc.pages[0].id, "width": 28, "height": 16, "transparent": true,
                    "view": {"x":0,"y":0,"zoom":1}, "rasterProfile": "figma",
                }))
                .unwrap();
            let pixels = engine.render(&options).unwrap();
            let sample = |x: usize| {
                let at = (8 * 28 + x) * 4;
                &pixels[at..at + 4]
            };
            let red = [255, 0, 0, 255];
            let green = [0, 255, 0, 255];
            let blue = [0, 0, 255, 255];
            assert_eq!(sample(2), &red);
            assert_eq!(sample(12), if hide_second { &blue } else { &green });
            assert_eq!(sample(20), if hide_second { &red } else { &blue });
        }
    }

    // ---------------- constraints ----------------

    #[test]
    fn constraints_map_with_parent_reference_size() {
        let mut changes = canvas_only();
        let mut frame = base_change("FRAME", 1, 2);
        frame["size"] = json!({"x": 300, "y": 200});
        let mut child = base_change("RECTANGLE", 1, 3);
        child["parentIndex"] = json!({"guid": guid(1, 2), "position": "!"});
        child["horizontalConstraint"] = json!("CENTER");
        child["verticalConstraint"] = json!("STRETCH");
        changes.extend([frame, child]);
        let doc = doc_with(changes).unwrap();
        let c = node_of(&doc, 1, 3)
            .constraints
            .as_ref()
            .expect("constraints");
        assert_eq!(c.horizontal, Anchor::Center);
        assert_eq!(c.vertical, Anchor::Stretch);
        assert_eq!(c.reference_width, Some(300.));
        assert_eq!(c.reference_height, Some(200.));
    }

    #[test]
    fn fixed_min_constraint_rejects() {
        let mut changes = canvas_only();
        let mut frame = base_change("FRAME", 1, 2);
        frame["size"] = json!({"x": 300, "y": 200});
        let mut child = base_change("RECTANGLE", 1, 3);
        child["parentIndex"] = json!({"guid": guid(1, 2), "position": "!"});
        child["horizontalConstraint"] = json!("FIXED_MIN");
        changes.extend([frame, child]);
        let err = doc_with(changes).unwrap_err();
        match err {
            Error::Unsupported(msg) => assert!(msg.contains("FIXED_MIN"), "{msg}"),
            other => panic!("{other:?}"),
        }
    }

    // ---------------- strokes ----------------

    #[test]
    fn stroke_details_map_cap_join_dash_and_weight() {
        let mut changes = canvas_only();
        let mut rect = base_change("ROUNDED_RECTANGLE", 1, 2);
        rect["strokePaints"] = json!([{
            "type": "SOLID",
            "color": {"r": 1.0, "g": 0.0, "b": 0.0, "a": 1.0},
        }]);
        rect["strokeWeight"] = json!(2.5);
        rect["strokeCap"] = json!("ROUND");
        rect["strokeJoin"] = json!("BEVEL");
        rect["dashPattern"] = json!([4, 2]);
        changes.push(rect);
        let doc = doc_with(changes).unwrap();
        let s = node_of(&doc, 1, 2).strokes.first().expect("stroke");
        assert_eq!(s.cap, "round");
        assert_eq!(s.join, "bevel");
        assert_eq!(s.dash, "4 2");
        assert!((s.width - 2.5).abs() < 1e-9);
        assert_eq!(s.paint.color, "#ff0000");
    }

    #[test]
    fn independent_uniform_border_weights_use_single_width() {
        let mut changes = canvas_only();
        let mut rect = base_change("RECTANGLE", 1, 2);
        rect["strokePaints"] =
            json!([{"type": "SOLID", "color": {"r": 0., "g": 0., "b": 0., "a": 1.}}]);
        rect["borderStrokeWeightsIndependent"] = json!(true);
        rect["borderTopWeight"] = json!(3);
        rect["borderRightWeight"] = json!(3);
        rect["borderBottomWeight"] = json!(3);
        rect["borderLeftWeight"] = json!(3);
        changes.push(rect);
        let doc = doc_with(changes).unwrap();
        let s = node_of(&doc, 1, 2).strokes.first().unwrap();
        assert!((s.width - 3.).abs() < 1e-9);
        assert!(!source_note(&doc, node_of(&doc, 1, 2), "figUntranslated").is_some());
    }

    #[test]
    fn non_uniform_border_weights_are_reported_not_silenced() {
        let mut changes = canvas_only();
        let mut rect = base_change("RECTANGLE", 1, 2);
        rect["strokePaints"] =
            json!([{"type": "SOLID", "color": {"r": 0., "g": 0., "b": 0., "a": 1.}}]);
        rect["borderStrokeWeightsIndependent"] = json!(true);
        rect["borderTopWeight"] = json!(3);
        rect["borderBottomWeight"] = json!(1);
        changes.push(rect);
        let mut ellipse = base_change("ELLIPSE", 1, 3);
        ellipse["strokePaints"] =
            json!([{"type": "SOLID", "color": {"r": 0., "g": 0., "b": 0., "a": 1.}}]);
        ellipse["borderStrokeWeightsIndependent"] = json!(true);
        ellipse["borderTopWeight"] = json!(3);
        ellipse["borderBottomWeight"] = json!(1);
        changes.push(ellipse);
        let doc = doc_with(changes).unwrap();
        assert_eq!(doc.schema_version, 38);
        let rect_node = node_of(&doc, 1, 2);
        assert_eq!(
            rect_node.stroke_weights.as_deref().copied(),
            Some([3., 1., 1., 1.])
        );
        assert!(source_note(&doc, rect_node, "figUntranslated").is_none());
        let ellipse_node = node_of(&doc, 1, 3);
        assert!(ellipse_node.stroke_weights.is_none());
        let note = source_note(&doc, ellipse_node, "figUntranslated").unwrap();
        assert!(note.contains("borderStrokeWeightsIndependent"), "{note}");
    }

    #[test]
    fn arrow_caps_map_to_end_markers_and_washi_reports() {
        let mut changes = canvas_only();
        let mut line = base_change("VECTOR", 1, 2);
        line["strokePaints"] =
            json!([{"type": "SOLID", "color": {"r": 0., "g": 0., "b": 0., "a": 1.}}]);
        line["strokeCap"] = json!("ARROW_LINES");
        changes.push(line);
        let mut washi = base_change("VECTOR", 1, 3);
        washi["strokePaints"] =
            json!([{"type": "SOLID", "color": {"r": 0., "g": 0., "b": 0., "a": 1.}}]);
        washi["strokeCap"] = json!("WASHI_TAPE_1");
        changes.push(washi);
        let doc = doc_with(changes).unwrap();
        assert_eq!(
            node_of(&doc, 1, 2).strokes[0].end_marker,
            crate::stroke::Marker::Arrow
        );
        let note = source_note(&doc, node_of(&doc, 1, 3), "figUntranslated").unwrap();
        assert!(note.contains("WASHI_TAPE_1"), "{note}");
    }

    #[test]
    fn extended_fig_arrow_caps_map_cleanly_without_butt_fallback() {
        let cases = [
            ("LINE_ARROW", crate::stroke::Marker::Arrow),
            ("TRIANGLE_ARROW", crate::stroke::Marker::Triangle),
            ("TRIANGLE_OPEN", crate::stroke::Marker::Triangle),
            ("DIAMOND_OPEN", crate::stroke::Marker::Diamond),
            ("CIRCLE_OPEN", crate::stroke::Marker::OpenCircle),
            ("SQUARE_FILLED", crate::stroke::Marker::Square),
            ("BAR", crate::stroke::Marker::Bar),
        ];
        let mut changes = canvas_only();
        for (idx, (cap, _)) in cases.iter().enumerate() {
            let mut line = base_change("VECTOR", 1, (idx + 2) as u64);
            line["strokePaints"] =
                json!([{"type": "SOLID", "color": {"r": 0., "g": 0., "b": 0., "a": 1.}}]);
            line["strokeCap"] = json!(cap);
            changes.push(line);
        }
        let doc = doc_with(changes).unwrap();
        for (idx, (cap, expected)) in cases.iter().enumerate() {
            let node = node_of(&doc, 1, (idx + 2) as u64);
            assert_eq!(node.strokes[0].end_marker, *expected, "cap {cap}");
            assert!(
                source_note(&doc, node, "figUntranslated").is_none(),
                "cap {cap} should not emit untranslated fallback warning"
            );
        }
    }

    #[test]
    fn unknown_shape_with_text_type_returns_structured_error_without_panic() {
        let mut changes = canvas_only();
        let mut shape = base_change("SHAPE_WITH_TEXT", 1, 2);
        shape["shapeWithTextType"] = json!("STAR_UNKNOWN_FUTURE_SHAPE");
        changes.push(shape);
        let err = doc_with(changes).expect_err("unknown shapeWithTextType must fail closed");
        assert!(
            matches!(err, Error::Unsupported(_)),
            "unexpected error: {err:?}"
        );
    }

    // ---------------- corners ----------------

    #[test]
    fn per_corner_radii_and_smoothing_map() {
        let mut changes = canvas_only();
        let mut rect = base_change("ROUNDED_RECTANGLE", 1, 2);
        rect["cornerRadius"] = json!(8);
        rect["rectangleTopLeftCornerRadius"] = json!(1);
        rect["rectangleTopRightCornerRadius"] = json!(2);
        rect["rectangleBottomRightCornerRadius"] = json!(3);
        rect["rectangleBottomLeftCornerRadius"] = json!(4);
        rect["cornerSmoothing"] = json!(0.6);
        changes.push(rect);
        let doc = doc_with(changes).unwrap();
        let n = node_of(&doc, 1, 2);
        assert_eq!(n.radii, [1., 2., 3., 4.]);
        assert!(
            (n.smoothing - 0.6).abs() < 1e-6,
            "smoothing {}",
            n.smoothing
        );
        // rects keep rounding in `radii`; corner_radius is polygon/star only
        assert_eq!(n.corner_radius, 0.);
    }

    #[test]
    fn scalar_corner_radius_fills_all_corners() {
        let mut changes = canvas_only();
        let mut rect = base_change("RECTANGLE", 1, 2);
        rect["cornerRadius"] = json!(12);
        changes.push(rect);
        let doc = doc_with(changes).unwrap();
        assert_eq!(node_of(&doc, 1, 2).radii, [12.; 4]);
    }

    // ---------------- effects ----------------

    #[test]
    fn all_four_effect_types_map_with_full_parameters() {
        let mut changes = canvas_only();
        let mut frame = base_change("FRAME", 1, 2);
        frame["effects"] = json!([
            {"type": "DROP_SHADOW", "color": {"r": 0.1, "g": 0.2, "b": 0.3, "a": 0.5},
             "offset": {"x": 4, "y": 6}, "radius": 10, "spread": 2, "visible": true},
            {"type": "INNER_SHADOW", "color": {"r": 0.5, "g": 0.1, "b": 0.1, "a": 0.8},
             "offset": {"x": -1, "y": -2}, "radius": 7, "spread": 3, "visible": true},
            {"type": "FOREGROUND_BLUR", "radius": 8, "visible": true},
            {"type": "BACKGROUND_BLUR", "radius": 12, "visible": false},
        ]);
        changes.push(frame);
        let doc = doc_with(changes).unwrap();
        let fx = &node_of(&doc, 1, 2).effects;
        assert_eq!(fx.len(), 4);
        assert_eq!(fx[0].kind, "shadow");
        assert!((fx[0].x - 4.).abs() < 1e-9 && (fx[0].y - 6.).abs() < 1e-9);
        assert!((fx[0].spread - 2.).abs() < 1e-9);
        assert_eq!(
            fx[0].color,
            "color(srgb 0.10000000149011612 0.20000000298023224 0.30000001192092896 / 1)"
        );
        assert!((fx[0].opacity - 0.5).abs() < 1e-9);
        assert_eq!(fx[1].kind, "inner-shadow");
        assert_eq!(
            fx[1].color,
            "color(srgb 0.5 0.10000000149011612 0.10000000149011612 / 1)"
        );
        assert!((fx[1].spread - 3.).abs() < 1e-9, "inner shadow spread");
        assert!((fx[1].x + 1.).abs() < 1e-9 && (fx[1].y + 2.).abs() < 1e-9);
        assert_eq!(fx[2].kind, "blur", "FOREGROUND_BLUR is the layer blur");
        assert!((fx[2].radius - 8.).abs() < 1e-9);
        assert_eq!(fx[3].kind, "background-blur");
        assert!(!fx[3].visible);
    }

    #[test]
    fn layer_blur_alias_maps_like_foreground_blur() {
        let mut changes = canvas_only();
        let mut frame = base_change("FRAME", 1, 2);
        frame["effects"] = json!([
            {"type": "LAYER_BLUR", "radius": 6, "visible": true},
        ]);
        changes.push(frame);
        let doc = doc_with(changes).unwrap();
        let fx = &node_of(&doc, 1, 2).effects;
        assert_eq!(fx.len(), 1);
        assert_eq!(fx[0].kind, "blur");
        assert!((fx[0].radius - 6.).abs() < 1e-9);
    }

    #[test]
    fn kiwi_progressive_marker_accepts_the_integer_enum_and_rejects_a_rest_number() {
        assert_eq!(
            fig_progressive_flag(&json!({"blurOpType": 1})).unwrap(),
            true
        );
        assert_eq!(
            fig_progressive_flag(&json!({"blurOpType": 0})).unwrap(),
            false
        );
        assert!(fig_progressive_flag(&json!({"blurType": 1})).is_err());
        assert!(
            fig_progressive_flag(&json!({"blurType": "PROGRESSIVE", "blurOpType": "NORMAL"}))
                .is_err()
        );
    }

    #[test]
    fn progressive_background_blur_maps_normalized_ends_onto_strengths() {
        for marker in ["blurType", "blurOpType"] {
            let mut changes = canvas_only();
            let mut frame = base_change("RECTANGLE", 1, 2);
            frame["size"] = json!({"x": 80, "y": 40});
            frame["effects"] = json!([{
                "type": "BACKGROUND_BLUR", "visible": true, "radius": 8, "startRadius": 0,
                marker: "PROGRESSIVE",
                "startOffset": {"x": 0, "y": 0.5}, "endOffset": {"x": 1, "y": 0.5}
            }]);
            changes.push(frame);
            let doc = doc_with(changes).unwrap();
            assert!(doc.schema_version >= 9, "{}", doc.schema_version);
            let fx = &node_of(&doc, 1, 2).effects[0];
            assert_eq!(fx.kind, "background-blur");
            assert_eq!(fx.radius, 1.);
            let gradient = fx.gradient_blur.as_ref().expect("two-end ramp");
            assert_eq!(gradient.start, [0., 20.]);
            assert_eq!(gradient.end, [80., 20.]);
            assert_eq!(
                (gradient.start_count, gradient.end_count, gradient.smooth),
                (0., 8., true)
            );
            assert!(source_note(&doc, node_of(&doc, 1, 2), "figUntranslated").is_none());
        }
    }

    #[test]
    fn progressive_background_blur_outside_the_strength_field_stays_uniform_and_is_named() {
        let mut changes = canvas_only();
        let mut frame = base_change("RECTANGLE", 1, 2);
        frame["size"] = json!({"x": 80, "y": 40});
        frame["effects"] = json!([{
            "type": "BACKGROUND_BLUR", "visible": true, "radius": 80, "startRadius": 0,
            "blurOpType": "PROGRESSIVE",
            "startOffset": {"x": 0, "y": 0}, "endOffset": {"x": 1, "y": 0}
        }]);
        changes.push(frame);
        let doc = doc_with(changes).unwrap();
        let fx = &node_of(&doc, 1, 2).effects[0];
        assert!(fx.gradient_blur.is_none());
        assert_eq!(fx.radius, 80.);
        let note = source_note(&doc, node_of(&doc, 1, 2), "figUntranslated").unwrap();
        assert!(
            note.contains("progressive-background-blur-radius-outside-model"),
            "{note}"
        );
    }

    #[test]
    fn equal_progressive_radii_stay_on_the_uniform_background_blur() {
        let mut changes = canvas_only();
        let mut frame = base_change("RECTANGLE", 1, 2);
        frame["effects"] = json!([{
            "type": "BACKGROUND_BLUR", "radius": 6, "startRadius": 6, "blurType": "PROGRESSIVE"
        }]);
        changes.push(frame);
        let doc = doc_with(changes).unwrap();
        let fx = &node_of(&doc, 1, 2).effects[0];
        assert!(fx.gradient_blur.is_none());
        assert_eq!(fx.radius, 6.);
        let note = source_note(&doc, node_of(&doc, 1, 2), "figUntranslated").unwrap();
        assert!(
            note.contains("progressive-background-blur-equal-radii-kept-uniform"),
            "{note}"
        );
    }

    #[test]
    fn progressive_background_blur_without_a_layer_box_names_the_limit() {
        let differing = json!({
            "type": "BACKGROUND_BLUR", "radius": 8, "startRadius": 0, "blurType": "PROGRESSIVE",
            "startOffset": {"x": 0, "y": 0.5}, "endOffset": {"x": 1, "y": 0.5}
        });
        let decision = progressive_background_import(&differing, None, "background-blur");
        assert!(decision.get("gradientBlur").is_none());
        assert!(decision.get("radius").is_none());
        assert_eq!(
            decision["note"],
            "progressive-background-blur-needs-layer-bounds"
        );
        let equal = json!({"type": "BACKGROUND_BLUR", "radius": 6, "startRadius": 6, "blurOpType": "PROGRESSIVE"});
        let uniform = progressive_background_import(&equal, None, "background-blur");
        assert_eq!(uniform["radius"], 6.);
        assert_eq!(
            uniform["note"],
            "progressive-background-blur-equal-radii-kept-uniform"
        );
        let placed = progressive_background_import(&differing, Some([80., 40.]), "background-blur");
        assert_eq!(placed["radius"], 1.);
        assert_eq!(placed["gradientBlur"]["start"], json!([0., 20.]));
        assert_eq!(placed["gradientBlur"]["end"], json!([80., 20.]));
        assert_eq!(placed["gradientBlur"]["startCount"], 0.);
        assert_eq!(placed["gradientBlur"]["endCount"], 8.);
        assert_eq!(placed["gradientBlur"]["smooth"], true);
        let layer = progressive_background_import(
            &json!({
                "type": "LAYER_BLUR", "radius": 6, "startRadius": 0, "blurType": "PROGRESSIVE"
            }),
            Some([80., 40.]),
            "blur",
        );
        assert!(layer.get("gradientBlur").is_none());
        assert_eq!(layer["note"], "progressive-layer-blur-endpoints-missing");
        assert!(
            progressive_background_import(
                &json!({"type": "BACKGROUND_BLUR", "radius": 4}),
                Some([80., 40.]),
                "background-blur"
            )
            .as_object()
            .unwrap()
            .is_empty()
        );
    }

    #[test]
    fn progressive_layer_blur_is_admitted_with_matching_layer_bounds() {
        let mut changes = canvas_only();
        let mut frame = base_change("RECTANGLE", 1, 2);
        frame["size"] = json!({"x": 80, "y": 40});
        frame["effects"] = json!([{
            "type": "LAYER_BLUR", "radius": 6, "startRadius": 0, "blurType": "PROGRESSIVE",
            "startOffset": {"x": 0, "y": 0}, "endOffset": {"x": 1, "y": 0}
        }]);
        changes.push(frame);
        let doc = doc_with(changes).unwrap();
        let fx = &node_of(&doc, 1, 2).effects[0];
        assert_eq!(fx.kind, "blur");
        assert_eq!(fx.radius, 1.);
        let gradient = fx.gradient_blur.as_ref().unwrap();
        assert_eq!(gradient.start, [0., 0.]);
        assert_eq!(gradient.end, [80., 0.]);
        assert_eq!(gradient.start_count, 0.);
        assert_eq!(gradient.end_count, 6.);
    }

    // ---------------- text ----------------

    #[test]
    fn figma_auto_line_height_uses_intrinsic_source_evidence() {
        let mut changes = canvas_only();
        let mut text = base_change("TEXT", 1, 2);
        text["textData"] = json!({"characters": "hello"});
        text["textAutoResize"] = json!("WIDTH_AND_HEIGHT");
        text["fontSize"] = json!(30);
        text["lineHeight"] = json!({"value": 100, "units": "PERCENT"});
        text["derivedTextData"] = json!({
            "layoutSize": {"y": 49},
            "fontMetaData": [{"fontLineHeight": 1.64}],
            "baselines": [{"lineY": 0, "lineHeight": 49.2}],
        });
        changes.push(text.clone());
        // The small writer schema omits derived text metrics. Exercise the
        // native converter with the measured fields present in a real FIG.
        let doc = document_from_canvas(
            &json!({"nodeChanges": changes}),
            BTreeMap::new(),
            Vec::new(),
        )
        .unwrap();
        let style = node_of(&doc, 1, 2).text_style.as_ref().unwrap();
        assert!(style.line_height_auto);
        assert_eq!(style.line_box_baseline, "figma-font-metrics");
        text["derivedTextData"]["layoutSize"]["y"] = json!(30);
        assert!(!has_fig_automatic_line_height(&text, 30., false));
        changes.pop();
        changes.push(text);
        let explicit = document_from_canvas(
            &json!({"nodeChanges": changes}),
            BTreeMap::new(),
            Vec::new(),
        )
        .unwrap();
        let explicit_style = node_of(&explicit, 1, 2).text_style.as_ref().unwrap();
        assert!(!explicit_style.line_height_auto);
        assert_eq!(explicit_style.line_box_baseline, "figma-pixel-leading");
    }

    #[test]
    fn text_node_level_style_maps() {
        let mut changes = canvas_only();
        let mut text = base_change("TEXT", 1, 2);
        text["textData"] = json!({"characters": "hello"});
        text["fontSize"] = json!(18);
        text["fontName"] = json!({"family": "Inter", "style": "Semi Bold"});
        text["lineHeight"] = json!({"value": 150, "units": "PERCENT"});
        text["letterSpacing"] = json!({"value": 2, "units": "PIXELS"});
        text["textAlignHorizontal"] = json!("CENTER");
        text["paragraphSpacing"] = json!(4);
        text["textCase"] = json!("UPPER");
        changes.push(text);
        let doc = doc_with(changes).unwrap();
        let n = node_of(&doc, 1, 2);
        assert_eq!(n.text, "hello");
        assert!((n.font_size - 18.).abs() < 1e-9);
        let style = n.text_style.as_ref().unwrap();
        assert!((style.line_height - 1.5).abs() < 1e-9);
        assert_eq!(style.line_box_baseline, "figma-pixel-leading");
        assert!((style.letter_spacing - 2.).abs() < 1e-9);
        assert_eq!(style.align, "center");
        assert!((style.paragraph_spacing - 4.).abs() < 1e-9);
        assert!((style.weight - 600.).abs() < 1e-9);
        assert!(style.wrap);
        assert_eq!(style.text_case, crate::font::TextCase::Upper);
        assert_eq!(doc.schema_version, 15);
        let note = source_note(&doc, n, "figUntranslated").unwrap();
        assert!(!note.contains("textCase=UPPER"), "{note}");
        assert!(note.contains("fontName.family=Inter"), "{note}");
    }

    #[test]
    fn pretty_wrap_survives_the_fig_binary_round_trip() {
        let mut changes = canvas_only();
        let mut text = base_change("TEXT", 1, 2);
        text["textData"] = json!({"characters":"Alpha delta gamma. Last word."});
        text["textAutoResize"] = json!("HEIGHT");
        text["fontSize"] = json!(12);
        text["textWrapStyle"] = json!("PRETTY");
        changes.push(text);
        let doc =
            document_from_canvas(&json!({"nodeChanges":changes}), BTreeMap::new(), Vec::new())
                .unwrap();
        let original = node_of(&doc, 1, 2);
        assert!(doc.schema_version >= 37);
        assert_eq!(original.text_style.as_ref().unwrap().wrap_style, "pretty");
        let bytes = crate::fig::export_fig(&doc).unwrap();
        let reopened = crate::fig::import_fig_native(&bytes).unwrap();
        let body = reopened.nodes.values().find(|n| n.kind == "text").unwrap();
        assert_eq!(body.text_style.as_ref().unwrap().wrap_style, "pretty");
        assert_eq!(body.text, original.text);
    }

    #[test]
    fn balance_wrap_and_ending_truncation_stay_editable_on_the_full_string() {
        let mut changes = canvas_only();
        let mut balanced = base_change("TEXT", 1, 2);
        balanced["textData"] = json!({"characters": "Alpha Delta Gamma Theta Sigma Omega"});
        balanced["fontSize"] = json!(12);
        balanced["textAutoResize"] = json!("HEIGHT");
        balanced["textWrapStyle"] = json!("BALANCE");
        changes.push(balanced);
        let doc = document_from_canvas(
            &json!({"nodeChanges": changes}),
            BTreeMap::new(),
            Vec::new(),
        )
        .unwrap();
        let style = node_of(&doc, 1, 2).text_style.as_ref().unwrap();
        assert!(style.wrap);
        assert_eq!(style.wrap_style, "balance");
        assert!(style.truncation.is_empty());
        assert!(doc.schema_version >= 37, "{}", doc.schema_version);

        let mut changes = canvas_only();
        let mut truncated = base_change("TEXT", 1, 2);
        truncated["textData"] = json!({"characters": "Parity text Esc QA"});
        truncated["fontSize"] = json!(12);
        truncated["textAutoResize"] = json!("NONE");
        truncated["textTruncation"] = json!("ENDING");
        truncated["derivedTextData"] = json!({"truncationStartIndex": 9});
        changes.push(truncated);
        let doc = document_from_canvas(
            &json!({"nodeChanges": changes}),
            BTreeMap::new(),
            Vec::new(),
        )
        .unwrap();
        let node = node_of(&doc, 1, 2);
        assert_eq!(node.text, "Parity text Esc QA");
        let style = node.text_style.as_ref().unwrap();
        assert!(style.wrap);
        assert_eq!(style.truncation, "ending");
        assert!(style.wrap_style.is_empty());
        assert!(doc.schema_version >= 37);

        let mut changes = canvas_only();
        let mut unknown = base_change("TEXT", 1, 2);
        unknown["textData"] = json!({"characters": "x"});
        unknown["textWrapStyle"] = json!("UNKNOWN");
        unknown["textTruncation"] = json!("MIDDLE");
        changes.push(unknown);
        let doc = document_from_canvas(
            &json!({"nodeChanges": changes}),
            BTreeMap::new(),
            Vec::new(),
        )
        .unwrap();
        let node = node_of(&doc, 1, 2);
        let style = node.text_style.as_ref().unwrap();
        assert!(style.wrap_style.is_empty());
        assert!(style.truncation.is_empty());
        let note = source_note(&doc, node, "figUntranslated").unwrap();
        assert!(note.contains("textWrapStyle=UNKNOWN"), "{note}");
        assert!(note.contains("textTruncation=MIDDLE"), "{note}");
    }

    #[test]
    fn absolute_line_height_divides_by_font_size() {
        let mut changes = canvas_only();
        let mut text = base_change("TEXT", 1, 2);
        text["textData"] = json!({"characters": "x"});
        text["fontSize"] = json!(20);
        text["lineHeight"] = json!({"value": 30, "units": "PIXELS"});
        changes.push(text);
        let doc = doc_with(changes).unwrap();
        let style = node_of(&doc, 1, 2).text_style.as_ref().unwrap();
        assert!((style.line_height - 1.5).abs() < 1e-9);
    }

    #[test]
    fn per_segment_runs_carry_font_size_weight_color_decoration() {
        let mut changes = canvas_only();
        let mut text = base_change("TEXT", 1, 2);
        text["textData"] = json!({
            "characters": "abCD", // utf16 lengths: all 1
            "characterStyleIDs": [0, 1, 1, 2],
            "styleOverrideTable": [
                {"styleID": 1, "fontSize": 24, "fontName": {"family": "Inter", "style": "Bold"},
                 "fillPaints": [{"type": "SOLID", "color": {"r": 1., "g": 0., "b": 0., "a": 1.}}],
                 "textDecoration": "UNDERLINE", "textCase": "LOWER"},
                {"styleID": 2, "fontSize": 10, "textDecoration": "STRIKETHROUGH"},
            ],
        });
        text["fontSize"] = json!(16);
        changes.push(text);
        let doc = doc_with(changes).unwrap();
        let n = node_of(&doc, 1, 2);
        let runs = &n.text_runs;
        assert_eq!(runs.len(), 2, "segments: bC (style 1), D (style 2)");
        assert_eq!(runs[0].start, 1);
        assert_eq!(runs[0].end, 3);
        assert_eq!(runs[0].font_size, Some(24.));
        assert_eq!(runs[0].weight, Some(700.));
        assert_eq!(runs[0].color.as_deref(), Some("#ff0000"));
        assert!(runs[0].underline);
        assert_eq!(runs[1].start, 3);
        assert_eq!(runs[1].end, 4);
        assert_eq!(runs[1].font_size, Some(10.));
        assert!(runs[1].strikethrough);
        assert_eq!(runs[0].text_case, Some(crate::font::TextCase::Lower));
        assert!(
            !source_note(&doc, n, "figUntranslated").is_some_and(|note| note.contains("textCase="))
        );
    }

    #[test]
    fn per_segment_line_height_and_letter_spacing_are_kept() {
        let mut changes = canvas_only();
        let mut text = base_change("TEXT", 1, 2);
        text["fontSize"] = json!(20);
        text["textData"] = json!({
            "characters": "ab",
            "characterStyleIDs": [1, 0],
            "styleOverrideTable": [{
                "styleID": 1,
                "fontSize": 10,
                "lineHeight": {"value": 20, "units": "PIXELS"},
                "letterSpacing": {"value": 10, "units": "PERCENT"}
            }],
        });
        changes.push(text);
        let doc = doc_with(changes).unwrap();
        let n = node_of(&doc, 1, 2);
        let run = &n.text_runs[0];
        assert!((run.line_height.unwrap() - 2.).abs() < 1e-9);
        assert!((run.letter_spacing.unwrap() - 1.).abs() < 1e-9);
        assert!(doc.schema_version >= 21);
        assert!(
            !source_note(&doc, n, "figUntranslated")
                .is_some_and(|note| note.contains("lineHeight") || note.contains("letterSpacing"))
        );
        let mut stale = doc.clone();
        stale.schema_version = 20;
        assert!(stale.validate().unwrap_err().contains("schema 21"));
    }

    // ---------------- prototype ----------------

    #[test]
    fn two_flow_starts_and_instant_click_navigate_are_playable() {
        let changes = vec![
            json!({
                "guid": guid(0, 1), "phase": "CREATED", "type": "CANVAS", "name": "Page 1",
                "parentIndex": {"guid": guid(0, 0), "position": ""},
            }),
            {
                let mut frame = base_change("FRAME", 1, 2);
                frame["name"] = json!("Frame 2");
                frame["size"] = json!({"x": 125.0, "y": 100.0});
                frame["parentIndex"]["position"] = json!("!");
                frame["prototypeStartingPoint"] =
                    json!({"name": "Details QA", "description": "", "position": "!"});
                frame["prototypeInteractions"] = json!([{
                    "event": {"interactionType": "ON_CLICK"},
                    "actions": [{
                        "transitionNodeID": guid(1, 3),
                        "connectionType": "INTERNAL_NODE",
                        "navigationType": "NAVIGATE",
                        "transitionType": "INSTANT_TRANSITION",
                        "transitionDuration": 0.0
                    }]
                }]);
                frame
            },
            {
                let mut frame = base_change("FRAME", 1, 3);
                frame["name"] = json!("Frame 3");
                frame["size"] = json!({"x": 100.0, "y": 80.0});
                frame["parentIndex"]["position"] = json!("\"");
                frame["prototypeStartingPoint"] =
                    json!({"name": "Flow 1", "description": "", "position": "\""});
                frame
            },
        ];
        let doc = document_from_canvas(
            &json!({"nodeChanges": changes}),
            BTreeMap::new(),
            Vec::new(),
        )
        .unwrap();
        assert!(doc.validate().is_ok(), "{:?}", doc.validate());
        let flows = doc.prototype.as_ref().unwrap().flows.as_ref().unwrap();
        assert_eq!(flows[0].name, "Details QA");
        assert_eq!(flows[0].start_node, "fig-1-2");
        assert_eq!(flows[1].name, "Flow 1");
        assert_eq!(flows[1].start_node, "fig-1-3");
        let click = &doc.prototype.as_ref().unwrap().interactions["fig-1-2"][0];
        assert_eq!(click.trigger, "click");
        assert_eq!(click.actions[0].target.as_deref(), Some("fig-1-3"));
        assert_eq!(click.actions[0].transition_style.as_deref(), Some("none"));
        assert!(doc.schema_version >= 35);
        assert!(source_note(&doc, node_of(&doc, 1, 2), "prototypeFlow").is_none());
        let encoded =
            crate::binfmt::encode_authored_json(&serde_json::to_string(&doc).unwrap()).unwrap();
        let reopened = crate::binfmt::decode(&encoded).unwrap();
        assert_eq!(reopened.prototype, doc.prototype);
        assert_eq!(reopened.nodes["fig-1-2"].width, 125.);
        assert_eq!(reopened.nodes["fig-1-3"].height, 80.);
    }

    #[test]
    fn prototype_interactions_bind_with_schema_field_names() {
        let mut changes = canvas_only();
        let mut frame = base_change("FRAME", 1, 2);
        frame["prototypeInteractions"] = json!([
            {"event": {"interactionType": "ON_CLICK"},
             "actions": [{"transitionNodeID": {"sessionID": 1, "localID": 9},
                          "navigationType": "NAVIGATE", "transitionType": "DISSOLVE",
                          "transitionDuration": 0.3}]},
            {"event": {"interactionType": "MOUSE_ENTER"}, "actions": [], "isDeleted": true},
        ]);
        changes.push(frame);
        let doc = doc_with(changes).unwrap();
        let binding =
            source_note(&doc, node_of(&doc, 1, 2), "prototypeFlow").expect("prototypeFlow binding");
        let flows: Vec<Value> = serde_json::from_str(binding).unwrap();
        assert_eq!(flows.len(), 1, "deleted interactions are skipped");
        assert_eq!(flows[0]["trigger"], "ON_CLICK");
        assert_eq!(flows[0]["destinationId"], "fig-1-9");
        assert_eq!(flows[0]["navigation"], "NAVIGATE");
        assert_eq!(flows[0]["transition"], "DISSOLVE");
        assert!((flows[0]["duration"].as_f64().unwrap() - 0.3).abs() < 1e-6);
    }

    #[test]
    fn maintained_hover_and_key_triggers_survive_export_import_export() {
        let mut changes = canvas_only();
        let mut target = base_change("FRAME", 1, 9);
        target["size"] = json!({"x": 100, "y": 80});
        changes.push(target);
        let mut frame = base_change("FRAME", 1, 2);
        frame["size"] = json!({"x": 100, "y": 80});
        frame["prototypeInteractions"] = json!([
            {"event": {"interactionType": "MOUSE_ENTER", "interactionMaintained": true},
             "actions": [{"transitionNodeID": {"sessionID": 1, "localID": 9},
                          "navigationType": "NAVIGATE", "transitionType": "DISSOLVE",
                          "transitionDuration": 0.2}]},
        ]);
        changes.push(frame);
        let mut doc = doc_with(changes).unwrap();
        let event = doc
            .prototype
            .as_mut()
            .and_then(|prototype| prototype.interactions.get_mut("fig-1-2"))
            .and_then(|events| events.first_mut())
            .expect("imported hover event");
        event.trigger = "while-hovering".into();
        event.end_actions = Some(vec![crate::prototype::Action {
            kind: "back".into(),
            ..Default::default()
        }]);
        doc.schema_version = 37;
        let reopened = import_fig_native(&export_fig(&doc).unwrap()).unwrap();
        let events = reopened
            .prototype
            .as_ref()
            .and_then(|prototype| prototype.interactions.get("fig-1-2"))
            .expect("frame interactions");
        assert_eq!(events[0].trigger, "while-hovering");
        assert_eq!(events[0].end_actions.as_ref().unwrap()[0].kind, "back");
        // The synthesized end action must not block a second export.
        assert!(export_fig(&reopened).is_ok());
    }

    #[test]
    fn issue_5857_media_prototype_triggers_survive_export_import_export() {
        let doc: crate::scene::Document = serde_json::from_value(json!({
            "schemaVersion": 38,
            "id": "media-triggers-5857",
            "name": "Media triggers",
            "pages": [{"id": "page", "name": "Page", "background": "#ffffff", "children": ["a", "b"]}],
            "nodes": {
                "a": {"id": "a", "kind": "frame", "name": "Video", "width": 100, "height": 80},
                "b": {"id": "b", "kind": "frame", "name": "Next", "width": 100, "height": 80}
            },
            "prototype": {"interactions": {"a": [
                {"trigger": "on-media-hit", "mediaHitTimeMs": 2500, "actions": [{"kind": "navigate", "target": "b"}]},
                {"trigger": "on-media-end", "actions": [{"kind": "navigate", "target": "b"}]}
            ]}}
        }))
        .unwrap();
        doc.validate().unwrap();
        let bytes = export_fig(&doc).expect("media triggers must export natively");
        let reopened = import_fig_native(&bytes).expect("media trigger archive reopens");
        reopened.validate().unwrap();
        let source = reopened
            .nodes
            .values()
            .find(|node| node.name == "Video")
            .expect("video node");
        let target = reopened
            .nodes
            .values()
            .find(|node| node.name == "Next")
            .expect("next node");
        let events = &reopened
            .prototype
            .as_ref()
            .and_then(|prototype| prototype.interactions.get(&source.id))
            .expect("video interactions");
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].trigger, "on-media-hit");
        assert_eq!(events[0].delay_ms, 2500);
        assert_eq!(events[0].actions[0].target.as_deref(), Some(target.id.as_str()));
        assert_eq!(events[1].trigger, "on-media-end");
        assert_eq!(events[1].delay_ms, 0);
        assert_eq!(events[1].actions[0].target.as_deref(), Some(target.id.as_str()));
        assert!(export_fig(&reopened).is_ok());
    }

    #[test]
    fn issue_5857_custom_end_actions_refuse_strict_and_degrade_in_compat_copy() {
        let doc: crate::scene::Document = serde_json::from_value(json!({
            "schemaVersion": 38,
            "id": "end-actions-5857",
            "name": "Custom end actions",
            "pages": [{"id": "page", "name": "Page", "background": "#ffffff", "children": ["a", "b"]}],
            "nodes": {
                "a": {"id": "a", "kind": "frame", "name": "Trigger", "width": 100, "height": 80},
                "b": {"id": "b", "kind": "frame", "name": "Next", "width": 100, "height": 80}
            },
            "prototype": {"interactions": {"a": [
                {"trigger": "while-hovering",
                 "actions": [{"kind": "navigate", "target": "b"}],
                 "endActions": [{"kind": "navigate", "target": "a"}]}
            ]}}
        }))
        .unwrap();
        doc.validate().unwrap();
        let before = serde_json::to_value(&doc).unwrap();
        let error = export_fig(&doc).expect_err("strict export must refuse custom end actions");
        assert!(
            error.to_string().contains("prototype end action"),
            "{error}"
        );
        let (bytes, _, _notes, discarded) =
            crate::fig::export::export_fig_relaxed_owned(doc.clone(), None, None)
                .expect("compatibility copy must degrade custom end actions");
        assert!(
            discarded.contains("discarded-prototype-end-action"),
            "{discarded:?}"
        );
        assert!(!bytes.is_empty());
        let reopened = import_fig_native(&bytes).expect("compatibility archive reopens");
        reopened.validate().unwrap();
        let source = reopened
            .nodes
            .values()
            .find(|node| node.name == "Trigger")
            .expect("trigger node");
        let target = reopened
            .nodes
            .values()
            .find(|node| node.name == "Next")
            .expect("next node");
        let event = &reopened
            .prototype
            .as_ref()
            .and_then(|prototype| prototype.interactions.get(&source.id))
            .and_then(|events| events.first())
            .expect("maintained interaction survives");
        assert_eq!(event.trigger, "while-hovering");
        assert_eq!(event.actions[0].target.as_deref(), Some(target.id.as_str()));
        let end = event.end_actions.as_ref().expect("native release behavior");
        assert_eq!(end.len(), 1);
        assert_eq!(end[0].kind, "back");
        assert_eq!(
            serde_json::to_value(&doc).unwrap(),
            before,
            "source document must not change"
        );
        assert!(export_fig(&reopened).is_ok());
    }

    // ---------------- transform ----------------

    #[test]
    fn overlay_presets_masks_and_custom_easing_fail_closed() {
        fn action_mut(doc: &mut crate::scene::Document) -> &mut crate::prototype::Action {
            doc.prototype
                .as_mut()
                .and_then(|prototype| prototype.interactions.get_mut("fig-1-2"))
                .and_then(|events| events.first_mut())
                .and_then(|event| event.actions.first_mut())
                .expect("overlay action")
        }
        let mut changes = canvas_only();
        let mut target = base_change("FRAME", 1, 9);
        target["size"] = json!({"x": 100, "y": 80});
        changes.push(target);
        let mut frame = base_change("FRAME", 1, 2);
        frame["size"] = json!({"x": 100, "y": 80});
        frame["prototypeInteractions"] = json!([
            {"event": {"interactionType": "ON_CLICK"},
             "actions": [{"transitionNodeID": {"sessionID": 1, "localID": 9},
                          "navigationType": "OVERLAY", "transitionType": "DISSOLVE",
                          "transitionDuration": 0.2}]},
        ]);
        changes.push(frame);
        let mut doc = doc_with(changes).unwrap();
        doc.schema_version = 39;
        action_mut(&mut doc).kind = "overlay".into();
        action_mut(&mut doc).overlay_position = Some(crate::prototype::OverlayPosition {
            origin: "center".into(),
            x: None,
            y: None,
            padding: 24.,
            background: true,
            background_color: Some("#000000".into()),
            background_opacity: Some(0.4),
            close_on_outside_click: Some(true),
        });
        let centered_bytes = export_fig(&doc).expect("center overlay with scrim exports natively");
        let centered_reopened = import_fig_native(&centered_bytes).unwrap();
        let centered_pos = centered_reopened
            .prototype
            .as_ref()
            .and_then(|p| p.interactions.get("fig-1-2"))
            .and_then(|e| e.first())
            .and_then(|e| e.actions.first())
            .and_then(|a| a.overlay_position.as_ref())
            .expect("center overlay position roundtrips");
        assert_eq!(centered_pos.origin, "center");
        assert_eq!(centered_pos.close_on_outside_click, Some(true));
        action_mut(&mut doc).overlay_position = Some(crate::prototype::OverlayPosition {
            origin: "top-left".into(),
            x: None,
            y: None,
            padding: 12.,
            background: true,
            background_color: None,
            background_opacity: None,
            close_on_outside_click: Some(true),
        });
        assert!(
            export_fig(&doc).is_err(),
            "non-zero edge padding on non-center preset overlay is unrepresentable"
        );
        action_mut(&mut doc).overlay_position = Some(crate::prototype::OverlayPosition {
            origin: "manual".into(),
            x: Some(4.),
            y: Some(8.),
            padding: 0.,
            background: true,
            background_color: None,
            background_opacity: None,
            close_on_outside_click: None,
        });
        action_mut(&mut doc).easing_curve = Some("cubic-bezier(0.2, 0, 0.4, 1)".into());
        let bezier_reopened =
            import_fig_native(&export_fig(&doc).expect("cubic-bezier exports natively")).unwrap();
        let bezier_easing = bezier_reopened
            .prototype
            .as_ref()
            .and_then(|p| p.interactions.get("fig-1-2"))
            .and_then(|e| e.first())
            .and_then(|e| e.actions.first())
            .and_then(|a| a.easing_curve.as_deref());
        assert_eq!(bezier_easing, Some("cubic-bezier(0.2, 0, 0.4, 1)"));
        action_mut(&mut doc).easing_curve = Some("unknown-custom-curve".into());
        assert!(
            export_fig(&doc).is_err(),
            "unknown custom easing has no wire representation"
        );
        action_mut(&mut doc).easing_curve = Some("ease-out".into());
        let reopened = import_fig_native(&export_fig(&doc).unwrap()).unwrap();
        let position = reopened
            .prototype
            .as_ref()
            .and_then(|prototype| prototype.interactions.get("fig-1-2"))
            .and_then(|events| events.first())
            .and_then(|event| event.actions.first())
            .and_then(|action| action.overlay_position.as_ref())
            .expect("manual overlay position");
        assert_eq!(position.origin, "manual");
        assert_eq!(position.x, Some(4.));
        assert_eq!(position.y, Some(8.));
    }

    #[test]
    fn horizontal_flip_passes_through_the_matrix() {
        let mut changes = canvas_only();
        let mut rect = base_change("RECTANGLE", 1, 2);
        rect["size"] = json!({"x": 40, "y": 20});
        rect["transform"] = json!({
            "m00": -1, "m01": 0, "m02": 100,
            "m10": 0, "m11": 1, "m12": 50,
        });
        changes.push(rect);
        let doc = doc_with(changes).unwrap();
        let n = node_of(&doc, 1, 2);
        // flip preserved: [-1, 0, 0, 1, 100, 50] — the old AABB path
        // rewrote this into a 180° rotation
        assert_eq!(n.transform.0, [-1., 0., 0., 1., 100., 50.]);
        assert!((n.width - 40.).abs() < 1e-9);
        assert!((n.height - 20.).abs() < 1e-9);
    }

    #[test]
    fn rotation_passes_through_without_aabb_rescaling() {
        let mut changes = canvas_only();
        let mut rect = base_change("RECTANGLE", 1, 2);
        rect["size"] = json!({"x": 40, "y": 20});
        // 90° CCW rotation about the node origin + translation
        rect["transform"] = json!({
            "m00": 0, "m01": -1, "m02": 200,
            "m10": 1, "m11": 0, "m12": 30,
        });
        changes.push(rect);
        let doc = doc_with(changes).unwrap();
        let n = node_of(&doc, 1, 2);
        assert_eq!(n.transform.0, [0., 1., -1., 0., 200., 30.]);
        assert!((n.width - 40.).abs() < 1e-9);
        assert!((n.height - 20.).abs() < 1e-9);
    }

    // ---------------- components ----------------

    #[test]
    fn symbol_maps_to_frame_with_component_binding() {
        let mut changes = canvas_only();
        let mut symbol = base_change("SYMBOL", 1, 2);
        symbol["size"] = json!({"x": 100, "y": 60});
        let mut child = base_change("RECTANGLE", 1, 3);
        child["parentIndex"] = json!({"guid": guid(1, 2), "position": "!"});
        changes.extend([symbol, child]);
        let doc = doc_with(changes).unwrap();
        let n = node_of(&doc, 1, 2);
        assert_eq!(
            n.kind, "frame",
            "SYMBOL is a component frame, not a bare group"
        );
        assert!(n.component.is_some());
        assert_eq!(source_note(&doc, n, "symbolID"), Some("fig-1-2"));
        assert_eq!(n.children, vec!["fig-1-3".to_string()]);
    }

    #[test]
    fn sketch_symbol_background_exclusion_reports_dropped_instance_tint() {
        let mut changes = canvas_only();
        let mut symbol = base_change("SYMBOL", 1, 2);
        symbol["size"] = json!({"x": 40, "y": 40});
        changes.push(symbol);
        let mut child = base_change("RECTANGLE", 1, 3);
        child["parentIndex"] = json!({"guid": guid(1, 2), "position": "!"});
        child["size"] = json!({"x": 8, "y": 8});
        changes.push(child);
        let mut instance = base_change("INSTANCE", 1, 4);
        instance["size"] = json!({"x": 40, "y": 40});
        instance["symbolData"] = json!({"symbolID": guid(1, 2), "symbolOverrides": []});
        changes.push(instance);
        let mut doc = doc_with(changes).unwrap();
        doc.design_system
            .get_or_insert_with(crate::design_system::DesignSystem::default)
            .sketch_containers
            .insert(
                "nodeMetadata".into(),
                json!({"fig-1-2": {"bindings": {"sketchIncludeBackgroundInInstance": "false"}}}),
            );
        let master = doc.nodes.get_mut("fig-1-2").unwrap();
        master.fills = vec![
            serde_json::from_value(json!({"id":"sketch-symbol-background","kind":"solid",
                "color":"#ff0000","opacity":1,"visible":true}))
            .unwrap(),
        ];
        let instance = doc.nodes.get_mut("fig-1-4").unwrap();
        instance.fills = vec![
            serde_json::from_value(json!({"id":"sketch-instance-tint","kind":"solid",
                "color":"#00aa88","opacity":0.35,"visible":true}))
            .unwrap(),
        ];
        let (bytes, _, notes) = crate::fig::export::export_fig_owned(doc, None, None).unwrap();
        assert!(
            notes.contains("sketch-instance-tint-omitted-in-fig"),
            "{notes:?}"
        );
        let reopened = import_fig_native(&bytes).unwrap();
        let root = &reopened.nodes["fig-1-4"]
            .instance
            .as_ref()
            .unwrap()
            .overrides["$root"];
        let fills = root["fills"].as_array().expect("root fill override");
        assert!(fills.is_empty(), "{fills:?}");
    }

    #[test]
    fn instance_override_field_set_round_trips() {
        let mut changes = canvas_only();
        let mut symbol = base_change("SYMBOL", 1, 2);
        symbol["size"] = json!({"x": 200, "y": 100});
        changes.push(symbol);
        let mut rect = base_change("RECTANGLE", 1, 3);
        rect["parentIndex"] = json!({"guid": guid(1, 2), "position": "!"});
        rect["size"] = json!({"x": 100, "y": 40});
        changes.push(rect);
        let mut label = base_change("TEXT", 1, 4);
        label["parentIndex"] = json!({"guid": guid(1, 2), "position": "\""});
        label["textData"] = json!({"characters": "Label"});
        label["fontSize"] = json!(16);
        changes.push(label);
        let mut slot = base_change("FRAME", 1, 12);
        slot["parentIndex"] = json!({"guid": guid(1, 2), "position": "#'"});
        slot["size"] = json!({"x": 100, "y": 50});
        changes.push(slot);
        let mut frame = base_change("FRAME", 1, 6);
        frame["size"] = json!({"x": 400, "y": 200});
        frame["stackMode"] = json!("HORIZONTAL");
        changes.push(frame);
        let mut instance = base_change("INSTANCE", 1, 5);
        instance["parentIndex"] = json!({"guid": guid(1, 6), "position": "!"});
        instance["symbolData"] = json!({
            "symbolID": {"sessionID": 1, "localID": 2},
            "symbolOverrides": [
                {"overrideKey": {"sessionID": 1, "localID": 3},
                 "fillPaints": [{"type": "SOLID", "color": {"r": 0., "g": 0., "b": 1., "a": 1.}}]},
            ],
        });
        changes.push(instance);
        let mut doc = doc_with(changes).unwrap();
        let instance_id = "fig-1-5".to_string();
        let mut text_style = serde_json::to_value(
            doc.nodes
                .get("fig-1-4")
                .and_then(|node| node.text_style.as_deref())
                .cloned()
                .unwrap_or_default(),
        )
        .unwrap();
        text_style["letterSpacing"] = json!(2.5);
        let overrides = &mut doc
            .nodes
            .get_mut(&instance_id)
            .unwrap()
            .instance
            .as_mut()
            .unwrap()
            .overrides;
        overrides.entry("$root".into()).or_default().extend([
            ("width".into(), json!(240.)),
            ("height".into(), json!(120.)),
            (
                "sizing".into(),
                json!({"width": "fill", "height": "fixed", "minWidth": 0.01,
                    "minHeight": 0.01, "maxWidth": 1e7, "maxHeight": 1e7,
                    "absolute": false, "columnSpan": 1, "rowSpan": 1}),
            ),
        ]);
        overrides.entry("fig-1-3".into()).or_default().extend([
            ("radii".into(), json!([1., 2., 3., 4.])),
            (
                "strokes".into(),
                json!([{"id": "s", "paint": {"kind": "solid", "color": "#ff0000"},
                    "width": 3.0, "align": "center", "visible": true}]),
            ),
            (
                "effects".into(),
                json!([{"id": "e", "kind": "shadow", "color": "#000000", "opacity": 0.25,
                    "x": 2.0, "y": 3.0, "radius": 4.0, "visible": true}]),
            ),
            (
                "exportSettings".into(),
                json!([{"id": "x", "format": "png", "scale": 2.0, "suffix": ""}]),
            ),
        ]);
        overrides.entry("fig-1-12".into()).or_default().extend([
            (
                "layout".into(),
                json!({"mode": "vertical", "gap": 6.0, "lineGap": 2.0,
                    "padding": [1.0, 2.0, 3.0, 4.0], "wrap": false,
                    "justify": "start", "align": "center", "columns": 1,
                    "fillRows": false}),
            ),
            (
                "constraints".into(),
                json!({"horizontal": "end", "vertical": "center"}),
            ),
        ]);
        overrides.entry("fig-1-4".into()).or_default().extend([
            ("fontSize".into(), json!(22.)),
            ("text".into(), json!("Changed")),
            ("textStyle".into(), text_style),
        ]);
        doc.schema_version = 38;
        let reopened = import_fig_native(&export_fig(&doc).unwrap()).unwrap();
        let reopened_overrides = reopened.nodes[&instance_id]
            .instance
            .as_ref()
            .expect("instance")
            .overrides
            .clone();
        let root = &reopened_overrides["$root"];
        assert_eq!(root["width"], json!(240.));
        assert_eq!(root["height"], json!(120.));
        assert_eq!(root["sizing"]["width"], json!("fill"));
        assert_eq!(root["sizing"]["maxWidth"], json!(1e7));
        let target = &reopened_overrides["fig-1-3"];
        assert_eq!(target["radii"], json!([1., 2., 3., 4.]));
        assert_eq!(target["strokes"][0]["width"], json!(3.));
        assert_eq!(target["strokes"][0]["paint"]["color"], json!("#ff0000"));
        assert_eq!(target["effects"][0]["kind"], json!("shadow"));
        assert_eq!(target["exportSettings"][0]["scale"], json!(2.));
        let layout = &reopened_overrides["fig-1-12"];
        assert_eq!(layout["layout"]["mode"], json!("vertical"));
        assert_eq!(layout["layout"]["padding"], json!([1., 2., 3., 4.]));
        assert_eq!(layout["constraints"]["horizontal"], json!("end"));
        let text = &reopened_overrides["fig-1-4"];
        assert_eq!(text["fontSize"], json!(22.));
        assert_eq!(text["text"], json!("Changed"));
        assert_eq!(text["textStyle"]["letterSpacing"], json!(2.5));
    }

    #[test]
    fn shared_text_style_keeps_its_font_size_across_export() {
        let changes = canvas_only();
        let mut doc = doc_with(changes).unwrap();
        let mut style = crate::font::TextStyle::default();
        style.letter_spacing = 1.5;
        doc.design_system = Some(Default::default());
        doc.design_system.as_mut().unwrap().styles.insert(
            "style-heading".into(),
            crate::design_system::SharedStyle {
                hidden_from_publishing: false,
                sketch_corners: None,
                name: "Heading".into(),
                kind: "text".into(),
                value: json!({ "fontSize": 28.0, "letterSpacing": 1.5,
                    "fontId": style.font_id.clone(), "weight": style.weight,
                    "lineHeight": style.line_height, "align": style.align,
                    "direction": style.direction }),
                strokes: Vec::new(),
                effects: Vec::new(),
                bindings: Default::default(),
            },
        );
        let reopened = import_fig_native(&export_fig(&doc).unwrap()).unwrap();
        let reopened_style = reopened
            .design_system
            .as_ref()
            .and_then(|system| system.styles.values().next())
            .expect("reopened text style");
        assert_eq!(reopened_style.value["fontSize"], json!(28.));
        assert_eq!(reopened_style.value["letterSpacing"], json!(1.5));
    }

    #[test]
    fn paint_style_linked_to_strokes_exports_through_its_fill_guid() {
        let mut changes = canvas_only();
        let mut rect = base_change("RECTANGLE", 1, 2);
        rect["size"] = json!({"x": 40, "y": 30});
        changes.push(rect);
        let mut doc = doc_with(changes).unwrap();
        doc.design_system = Some(Default::default());
        doc.design_system.as_mut().unwrap().styles.insert(
            "style-brand".into(),
            crate::design_system::SharedStyle {
                hidden_from_publishing: false,
                sketch_corners: None,
                name: "Brand".into(),
                kind: "paint".into(),
                value: json!([{ "kind": "solid", "color": "#ff0000", "opacity": 1.0,
                    "visible": true, "blend": "normal" }]),
                strokes: Vec::new(),
                effects: Vec::new(),
                bindings: Default::default(),
            },
        );
        doc.nodes
            .get_mut("fig-1-2")
            .unwrap()
            .style_refs
            .insert("strokes".into(), "style-brand".into());
        let reopened = import_fig_native(&export_fig(&doc).unwrap()).unwrap();
        let style_refs = reopened.nodes["fig-1-2"]
            .style_refs
            .get("strokes")
            .expect("stroke style reference");
        assert!(
            reopened
                .design_system
                .as_ref()
                .is_some_and(|system| system.styles.contains_key(style_refs))
        );
    }

    #[test]
    fn component_set_property_definitions_reach_each_variant() {
        use crate::components::{Component, PropertyKind};
        use crate::scene::Document;
        let mut doc: Document = serde_json::from_value(json!({
            "schemaVersion": 38, "id": "set-doc", "name": "set", "rasterProfile": "analytic",
            "pages": [{"id": "p", "name": "Page", "children": ["set"], "background": "#ffffff"}],
            "nodes": {
                "set": {"id": "set", "kind": "frame", "name": "Button", "width": 200, "height": 100,
                    "children": ["on", "off"], "componentSet": true},
                "on": {"id": "on", "kind": "frame", "name": "State=On", "width": 100, "height": 100,
                    "children": ["on-icon"], "component": {}},
                "off": {"id": "off", "kind": "frame", "name": "State=Off", "width": 100, "height": 100,
                    "children": ["off-icon"], "component": {}},
                "on-icon": {"id": "on-icon", "kind": "rectangle", "width": 20, "height": 20, "children": []},
                "off-icon": {"id": "off-icon", "kind": "rectangle", "width": 20, "height": 20, "children": []},
            }
        }))
        .unwrap();
        let def = json!({
            "id": {"sessionID": 2, "localID": 1},
            "name": "Show Badge",
            "type": "BOOL",
            "initialValue": {"boolValue": true},
        });
        let mut records = std::collections::BTreeMap::new();
        records.insert(
            "set".to_string(),
            json!({
                "type": "COMPONENT_SET",
                "componentPropDefs": [def],
            }),
        );
        records.insert(
            "on-icon".to_string(),
            json!({
                "type": "RECTANGLE",
                "componentPropRefs": [{
                    "defID": {"sessionID": 2, "localID": 1},
                    "componentPropNodeField": "VISIBLE",
                }],
            }),
        );
        records.insert(
            "off-icon".to_string(),
            json!({
                "type": "RECTANGLE",
                "componentPropRefs": [{
                    "defID": {"sessionID": 2, "localID": 1},
                    "componentPropNodeField": "VISIBLE",
                }],
            }),
        );
        let mut notes = Vec::new();
        super::components::import_component_set_properties(&mut doc, &records, &mut notes).unwrap();
        for variant in ["on", "off"] {
            let component: &Component = doc.nodes[variant].component.as_ref().unwrap();
            let property = component.properties.get("fig-2-1").expect("set property");
            assert_eq!(property.kind, PropertyKind::Boolean);
            assert_eq!(property.default_value, json!(true));
            assert!(!property.target_key.is_empty());
        }
    }

    #[test]
    fn nested_swap_override_paths_resolve_against_the_swapped_component() {
        let mut changes = canvas_only();
        let mut outer = base_change("SYMBOL", 1, 2);
        outer["size"] = json!({"x": 200, "y": 100});
        changes.push(outer);
        let mut inner_a = base_change("SYMBOL", 1, 7);
        inner_a["size"] = json!({"x": 100, "y": 80});
        changes.push(inner_a);
        let mut icon_a = base_change("RECTANGLE", 1, 8);
        icon_a["parentIndex"] = json!({"guid": guid(1, 7), "position": "!"});
        icon_a["componentKey"] = json!("icon_key");
        changes.push(icon_a);
        let mut inner_b = base_change("SYMBOL", 1, 9);
        inner_b["size"] = json!({"x": 100, "y": 80});
        changes.push(inner_b);
        let mut icon_b = base_change("RECTANGLE", 1, 10);
        icon_b["parentIndex"] = json!({"guid": guid(1, 9), "position": "!"});
        icon_b["componentKey"] = json!("icon_key");
        changes.push(icon_b);
        let mut nested = base_change("INSTANCE", 1, 11);
        nested["parentIndex"] = json!({"guid": guid(1, 2), "position": "!"});
        nested["symbolData"] = json!({"symbolID": {"sessionID": 1, "localID": 7}});
        changes.push(nested);
        let mut root = base_change("INSTANCE", 1, 5);
        root["symbolData"] = json!({"symbolID": {"sessionID": 1, "localID": 2}});
        changes.push(root);
        let mut doc = doc_with(changes).unwrap();
        let overrides = &mut doc
            .nodes
            .get_mut("fig-1-5")
            .unwrap()
            .instance
            .as_mut()
            .unwrap()
            .overrides;
        overrides
            .entry("fig-1-11".into())
            .or_default()
            .insert("swapComponent".into(), json!("fig-1-9"));
        overrides
            .entry("fig-1-11/fig-1-10".into())
            .or_default()
            .extend([("width".into(), json!(33.)), ("height".into(), json!(44.))]);
        doc.schema_version = 38;
        let reopened = import_fig_native(&export_fig(&doc).unwrap()).unwrap();
        let reopened_overrides = &reopened.nodes["fig-1-5"]
            .instance
            .as_ref()
            .expect("instance")
            .overrides;
        let nested_fields = reopened_overrides
            .get("fig-1-11/fig-1-10")
            .expect("nested path resolves through the swapped component");
        assert_eq!(nested_fields["width"], json!(33.));
        assert_eq!(nested_fields["height"], json!(44.));
        assert_eq!(
            reopened_overrides["fig-1-11"]["swapComponent"],
            json!("fig-1-9")
        );
    }

    #[test]
    fn instance_maps_to_frame_with_component_id_and_overrides() {
        let mut changes = canvas_only();
        changes.push(base_change("SYMBOL", 1, 2));
        let mut label = base_change("TEXT", 1, 3);
        label["parentIndex"] = json!({"guid": guid(1, 2), "position": "!"});
        label["textData"] = json!({"characters": "Label"});
        changes.push(label);
        let mut instance = base_change("INSTANCE", 1, 5);
        instance["symbolData"] = json!({
            "symbolID": {"sessionID": 1, "localID": 2},
            "symbolOverrides": [
                {"overrideKey": {"sessionID": 1, "localID": 3},
                 "fillPaints": [{"type": "SOLID", "color": {"r": 0., "g": 0., "b": 1., "a": 1.}}],
                 "fontSize": 12},
            ],
        });
        changes.push(instance);
        let doc = doc_with(changes).unwrap();
        let n = node_of(&doc, 1, 5);
        assert_eq!(n.kind, "frame");
        let instance = n.instance.as_ref().expect("instance");
        assert_eq!(instance.component_id, "fig-1-2");
        let fields = instance.overrides.get("fig-1-3").expect("override entry");
        // fillPaints translated to a kernel paint, fontSize kept raw
        let paints = fields.get("fills").and_then(Value::as_array).unwrap();
        assert_eq!(paints[0]["color"], "#0000ff");
        assert_eq!(fields.get("fontSize"), Some(&json!(12.)));
    }

    // ---------------- pages / misc ----------------

    #[test]
    fn canvas_background_and_names_map() {
        let changes = vec![json!({
            "guid": guid(0, 1), "phase": "CREATED", "type": "CANVAS",
            "name": "Home", "backgroundColor": {"r": 0.2, "g": 0.4, "b": 0.6, "a": 1.0},
            "parentIndex": {"guid": guid(0, 0), "position": ""},
        })];
        let doc = doc_with(changes).unwrap();
        assert_eq!(doc.pages.len(), 1);
        assert_eq!(doc.pages[0].name, "Home");
        assert_eq!(
            doc.pages[0].background,
            "color(srgb 0.20000000298023224 0.4000000059604645 0.6000000238418579 / 1)"
        );
    }

    #[test]
    fn updated_and_removed_phases_merge_by_guid() {
        let mut changes = canvas_only();
        let mut created = base_change("RECTANGLE", 1, 2);
        created["name"] = json!("before");
        let mut updated = created.clone();
        updated["phase"] = json!("UPDATED");
        updated["name"] = json!("after");
        let removed = {
            let mut r = base_change("RECTANGLE", 1, 3);
            r["phase"] = json!("REMOVED");
            r
        };
        changes.extend([created, updated, removed]);
        let doc = doc_with(changes).unwrap();
        assert_eq!(node_of(&doc, 1, 2).name, "after");
        assert!(!doc.nodes.contains_key("fig-1-3"), "REMOVED deletes");
    }

    #[test]
    fn frame_clips_unless_mask_disabled() {
        let mut changes = canvas_only();
        let mut frame = base_change("FRAME", 1, 2);
        frame["frameMaskDisabled"] = json!(true);
        changes.push(frame);
        changes.push(base_change("FRAME", 1, 3));
        let doc = doc_with(changes).unwrap();
        assert!(!node_of(&doc, 1, 2).clip);
        assert!(node_of(&doc, 1, 3).clip);
    }

    #[test]
    fn boolean_operation_maps_union_and_xor() {
        let mut changes = canvas_only();
        let mut op = base_change("BOOLEAN_OPERATION", 1, 2);
        op["booleanOperation"] = json!("XOR");
        changes.push(op);
        changes.push(base_change("BOOLEAN_OPERATION", 1, 3));
        for (id, parent) in [(4, 2), (5, 3)] {
            let mut child = base_change("RECTANGLE", 1, id);
            child["parentIndex"] = json!({"guid":guid(1,parent),"position":"!"});
            changes.push(child);
        }
        let doc = doc_with(changes).unwrap();
        assert_eq!(
            node_of(&doc, 1, 2).boolean_operation,
            Some(crate::boolean::Operation::Exclude)
        );
        assert_eq!(
            node_of(&doc, 1, 3).boolean_operation,
            Some(crate::boolean::Operation::Union)
        );
    }

    #[test]
    fn star_inner_radius_reads_star_inner_scale() {
        let mut changes = canvas_only();
        let mut star = base_change("STAR", 1, 2);
        star["count"] = json!(6);
        star["starInnerScale"] = json!(0.42);
        changes.push(star);
        let doc = doc_with(changes).unwrap();
        let n = node_of(&doc, 1, 2);
        assert_eq!(n.points, 6);
        assert!(
            (n.inner_radius - 0.42).abs() < 1e-6,
            "inner {}",
            n.inner_radius
        );
    }

    #[test]
    fn luminance_mask_maps_and_outline_reports() {
        let mut changes = canvas_only();
        let mut mask = base_change("ELLIPSE", 1, 2);
        mask["mask"] = json!(true);
        mask["maskType"] = json!("LUMINANCE");
        changes.push(mask.clone());
        let doc = doc_with(changes).unwrap();
        assert_eq!(node_of(&doc, 1, 2).mask_type.as_deref(), Some("luminance"));
        mask["maskType"] = json!("OUTLINE");
        let mut changes = canvas_only();
        changes.push(mask);
        assert_eq!(
            node_of(&doc_with(changes).unwrap(), 1, 2)
                .mask_type
                .as_deref(),
            Some("outline")
        );
    }

    #[test]
    fn layout_import_survives_document_validation() {
        let mut changes = canvas_only();
        let mut frame = base_change("FRAME", 1, 2);
        frame["size"] = json!({"x": 300, "y": 200});
        frame["stackMode"] = json!("VERTICAL");
        frame["stackSpacing"] = json!(8);
        let mut child = base_change("ROUNDED_RECTANGLE", 1, 3);
        child["parentIndex"] = json!({"guid": guid(1, 2), "position": "!"});
        child["cornerRadius"] = json!(4);
        child["fillPaints"] =
            json!([{"type": "SOLID", "color": {"r": 0.9, "g": 0.9, "b": 0.9, "a": 1.0}}]);
        changes.extend([frame, child]);
        let doc = doc_with(changes).unwrap();
        assert!(doc.validate().is_ok(), "{:?}", doc.validate().err());
        assert!(doc.schema_version >= 4);
    }

    // ---------------- new node types (doc 21 gap list) ----------------

    #[test]
    fn sticky_maps_to_frame_with_board_content() {
        let mut changes = canvas_only();
        let mut sticky = base_change("STICKY", 1, 2);
        sticky["fillPaints"] =
            json!([{"type": "SOLID", "color": {"r": 1., "g": 0.9, "b": 0.2, "a": 1.}}]);
        sticky["textData"] = json!({"characters": "remember"});
        sticky["fontSize"] = json!(18);
        changes.push(sticky);
        let doc = doc_with(changes).unwrap();
        let n = node_of(&doc, 1, 2);
        assert_eq!(n.kind, "frame");
        let board = n.board.as_ref().expect("board");
        assert_eq!(board.kind, "sticky");
        assert_eq!(n.text, "remember");
        assert!((n.font_size - 18.).abs() < 1e-9);
        assert!(doc.validate().is_ok(), "{:?}", doc.validate().err());
        assert!(doc.schema_version >= 10);
    }

    #[test]
    fn sticky_imports_per_segment_runs_from_style_table() {
        // Multi-style sticky: "big small" with per-segment fontSize and
        // color via characterStyleIDs + styleOverrideTable; segments
        // without style data keep the whole-string fallback.
        let mut changes = canvas_only();
        let mut sticky = base_change("STICKY", 1, 2);
        sticky["textData"] = json!({
            "characters": "big small",
            "characterStyleIDs": [0, 0, 0, 1, 1, 1, 1, 1, 1],
            "styleOverrideTable": [
                {"styleID": 1, "fontSize": 24,
                 "fillPaints": [{"type": "SOLID", "color": {"r": 1., "g": 0., "b": 0., "a": 1.}}],
                 "textDecoration": "UNDERLINE"}
            ]
        });
        changes.push(sticky);
        let doc = doc_with(changes).unwrap();
        let n = node_of(&doc, 1, 2);
        assert_eq!(n.board.as_ref().unwrap().kind, "sticky");
        assert_eq!(n.text, "big small");
        let runs = &n.text_runs;
        assert_eq!(runs.len(), 1, "only the styled segment becomes a run");
        assert_eq!((runs[0].start, runs[0].end), (3, 9));
        assert_eq!(runs[0].font_size, Some(24.));
        assert_eq!(runs[0].color.as_deref(), Some("#ff0000"));
        assert!(runs[0].underline);
        assert!(doc.validate().is_ok(), "{:?}", doc.validate().err());

        // Fallback: no style table at all → whole-string, no runs.
        let mut changes = canvas_only();
        let mut plain = base_change("STICKY", 1, 2);
        plain["textData"] = json!({"characters": "plain"});
        changes.push(plain);
        let doc = doc_with(changes).unwrap();
        assert!(node_of(&doc, 1, 2).text_runs.is_empty());
        assert!(doc.validate().is_ok(), "{:?}", doc.validate().err());
    }

    #[test]
    fn code_block_maps_language_and_characters() {
        let mut changes = canvas_only();
        let mut code = base_change("CODE_BLOCK", 1, 2);
        code["codeBlockLanguage"] = json!("PYTHON");
        code["textData"] = json!({"characters": "print(1)"});
        changes.push(code);
        let mut rust_unsupported = base_change("CODE_BLOCK", 1, 3);
        rust_unsupported["codeBlockLanguage"] = json!("CPP");
        changes.push(rust_unsupported);
        let doc = doc_with(changes).unwrap();
        let n = node_of(&doc, 1, 2);
        assert_eq!(n.board.as_ref().unwrap().kind, "code-block");
        assert_eq!(
            n.board.as_ref().unwrap().language.as_deref(),
            Some("python")
        );
        assert_eq!(n.text, "print(1)");
        let note = source_note(&doc, node_of(&doc, 1, 3), "figUntranslated")
            .expect("unsupported language reported");
        assert!(note.contains("codeBlockLanguage=CPP"), "{note}");
    }

    #[test]
    fn shape_with_text_maps_supported_shapes_and_rejects_the_rest() {
        let mut changes = canvas_only();
        let mut shape = base_change("SHAPE_WITH_TEXT", 1, 2);
        shape["shapeWithTextType"] = json!("DIAMOND");
        shape["textData"] = json!({"characters": "decision"});
        changes.push(shape);
        let doc = doc_with(changes).unwrap();
        let n = node_of(&doc, 1, 2);
        assert_eq!(n.board.as_ref().unwrap().kind, "shape-whiteboard-diamond");
        assert_eq!(n.text, "decision");
        assert!(doc.validate().is_ok(), "{:?}", doc.validate().err());

        // v106 FigJam shape variants (e.g. PARALLELOGRAM_RIGHT) now map cleanly (#2818).
        let mut para_changes = canvas_only();
        let mut para = base_change("SHAPE_WITH_TEXT", 1, 2);
        para["shapeWithTextType"] = json!("PARALLELOGRAM_RIGHT");
        para_changes.push(para);
        let para_doc = doc_with(para_changes).unwrap();
        assert!(para_doc.validate().is_ok());

        // truly unknown shape variants still reject by name with the payload
        let mut changes = canvas_only();
        let mut bad = base_change("SHAPE_WITH_TEXT", 1, 2);
        bad["shapeWithTextType"] = json!("FUTURE_UNKNOWN_SHAPE");
        changes.push(bad);
        let err = document_from_canvas(&json!({"nodeChanges": changes}), BTreeMap::new(), vec![])
            .unwrap_err();
        match err {
            Error::Unsupported(msg) => assert!(msg.contains("FUTURE_UNKNOWN_SHAPE"), "{msg}"),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn table_maps_dimensions_and_cells_and_rejects_oversized() {
        let mut changes = canvas_only();
        let mut table = base_change("TABLE", 1, 2);
        table["size"] = json!({"x": 400, "y": 300});
        table["tableRowHeights"] = json!({"entries": [
            {"id": guid(1, 30), "size": 40.},
            {"id": guid(1, 31), "size": 40.},
        ]});
        table["tableColumnWidths"] = json!({"entries": [
            {"id": guid(1, 32), "size": 100.},
            {"id": guid(1, 33), "size": 100.},
            {"id": guid(1, 34), "size": 100.},
        ]});
        let mut cell = base_change("TABLE_CELL", 1, 3);
        cell["parentIndex"] = json!({"guid": guid(1, 2), "position": "!"});
        cell["textData"] = json!({"characters": "A1"});
        changes.extend([table, cell]);
        let doc = doc_with(changes).unwrap();
        let board = node_of(&doc, 1, 2).board.as_ref().unwrap();
        assert_eq!(board.kind, "table");
        assert_eq!(board.rows, Some(2));
        assert_eq!(board.columns, Some(3));
        assert_eq!(node_of(&doc, 1, 2).children, vec!["fig-1-3".to_string()]);
        assert_eq!(node_of(&doc, 1, 3).kind, "text");
        assert_eq!(node_of(&doc, 1, 3).text, "A1");
        assert!(doc.validate().is_ok(), "{:?}", doc.validate().err());

        // a 60-row table exceeds the kernel budget and rejects by name
        let mut changes = canvas_only();
        let mut huge = base_change("TABLE", 1, 2);
        let rows: Vec<Value> = (0..60)
            .map(|i| json!({"id": guid(2, i), "size": 20.}))
            .collect();
        huge["tableRowHeights"] = json!({"entries": rows});
        huge["tableColumnWidths"] = json!({"entries": [{"id": guid(2, 99), "size": 50.}]});
        changes.push(huge);
        let err = doc_with(changes).unwrap_err();
        match err {
            Error::Unsupported(msg) => assert!(msg.contains("TABLE"), "{msg}"),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn connector_maps_endpoints_and_line_style() {
        let mut changes = canvas_only();
        // connector endpoints reference real nodes (kernel validate
        // requires attached endpoints to exist and carry an anchor)
        let mut left = base_change("RECTANGLE", 1, 5);
        left["parentIndex"] = json!({"guid": guid(0, 1), "position": "!"});
        let mut right = base_change("RECTANGLE", 1, 6);
        right["parentIndex"] = json!({"guid": guid(0, 1), "position": "\""});
        let mut connector = base_change("CONNECTOR", 1, 2);
        connector["parentIndex"] = json!({"guid": guid(0, 1), "position": "#"});
        connector["connectorStart"] = json!({
            "endpointNodeID": {"sessionID": 1, "localID": 5},
            "position": {"x": 10., "y": 20.},
            "magnet": "TOP"
        });
        connector["connectorEnd"] = json!({
            "endpointNodeID": {"sessionID": 1, "localID": 6},
            "position": {"x": 110., "y": 140.},
            "magnet": "RIGHT"
        });
        connector["connectorLineStyle"] = json!("ELBOWED");
        changes.extend([left, right, connector]);
        let doc = doc_with(changes).unwrap();
        let n = node_of(&doc, 1, 2);
        assert_eq!(n.kind, "vector");
        assert!(
            n.bindings.is_empty(),
            "exact magnet edges map without degradation notes"
        );
        let c = n.connector.as_ref().expect("connector");
        assert_eq!(c.style, "elbow");
        assert_eq!(c.from.node_id.as_deref(), Some("fig-1-5"));
        assert!((c.from.point.x - 10.).abs() < 1e-9);
        assert_eq!(c.to.node_id.as_deref(), Some("fig-1-6"));
        assert!((c.to.point.y - 140.).abs() < 1e-9);
        // magnet edges map onto the unit-side anchors
        let top = c.from.anchor.expect("attached endpoint anchor");
        assert!((top.x - 0.5).abs() < 1e-9 && (top.y - 0.).abs() < 1e-9);
        let side = c.to.anchor.expect("attached endpoint anchor");
        assert!((side.x - 1.).abs() < 1e-9 && (side.y - 0.5).abs() < 1e-9);
        assert!(doc.validate().is_ok(), "{:?}", doc.validate().err());
        assert!(doc.schema_version >= 10);
    }

    #[test]
    fn auto_magnet_connector_approximates_center_with_a_note() {
        let mut changes = canvas_only();
        let mut left = base_change("RECTANGLE", 1, 5);
        left["parentIndex"] = json!({"guid": guid(0, 1), "position": "!"});
        let mut connector = base_change("CONNECTOR", 1, 2);
        connector["parentIndex"] = json!({"guid": guid(0, 1), "position": "#"});
        connector["connectorStart"] = json!({
            "endpointNodeID": {"sessionID": 1, "localID": 5},
            "position": {"x": 0., "y": 0.},
            "magnet": "AUTO"
        });
        connector["connectorEnd"] = json!({"position": {"x": 50., "y": 50.}});
        changes.extend([left, connector]);
        let doc = doc_with(changes).unwrap();
        let n = node_of(&doc, 1, 2);
        let c = n.connector.as_ref().unwrap();
        let anchor = c.from.anchor.unwrap();
        assert!((anchor.x - 0.5).abs() < 1e-9 && (anchor.y - 0.5).abs() < 1e-9);
        let note = source_note(&doc, n, "figUntranslated").unwrap();
        assert!(note.contains("connectorMagnet=AUTO->center"), "{note}");
    }

    #[test]
    fn curved_connector_degrades_with_a_note() {
        let mut changes = canvas_only();
        let mut connector = base_change("CONNECTOR", 1, 2);
        connector["connectorStart"] = json!({"position": {"x": 0., "y": 0.}});
        connector["connectorEnd"] = json!({"position": {"x": 50., "y": 50.}});
        connector["connectorLineStyle"] = json!("CURVED");
        changes.push(connector);
        let doc = doc_with(changes).unwrap();
        let n = node_of(&doc, 1, 2);
        assert_eq!(n.connector.as_ref().unwrap().style, "straight");
        let note = source_note(&doc, n, "figUntranslated").unwrap();
        assert!(note.contains("connectorLineStyle=CURVED"), "{note}");
    }

    // ---------------- paint gap closures ----------------

    #[test]
    fn gradient_transform_maps_onto_paint_transform() {
        let mut changes = canvas_only();
        let mut rect = base_change("RECTANGLE", 1, 2);
        rect["fillPaints"] = json!([{
            "type": "GRADIENT_LINEAR",
            "stops": [
                {"position": 0., "color": {"r": 0., "g": 0., "b": 0., "a": 1.}},
                {"position": 1., "color": {"r": 1., "g": 1., "b": 1., "a": 1.}},
            ],
            "transform": {"m00": 0.7, "m01": -0.3, "m02": 0.2,
                           "m10": 0.3, "m11": 0.7, "m12": -0.1},
        }]);
        changes.push(rect);
        let doc = doc_with(changes).unwrap();
        let paint = &node_of(&doc, 1, 2).fills[0];
        assert_eq!(paint.kind, "linear");
        let t = paint.transform.expect("gradient transform");
        // The authored matrix sends the UV origin and its two basis
        // points to these gradient coordinates. Paint maps them back.
        for ((gx, gy), (u, v)) in [
            ((0.2, -0.1), (0., 0.)),
            ((0.9, 0.2), (1., 0.)),
            ((-0.1, 0.6), (0., 1.)),
        ] {
            let point = t.point(crate::math::Point::new(gx, gy));
            assert!(
                (point.x - u).abs() < 1e-6 && (point.y - v).abs() < 1e-6,
                "{point:?}"
            );
        }
    }

    #[test]
    fn image_scale_mode_maps_fill_and_fit() {
        let mut changes = canvas_only();
        let mut image = base_change("RECTANGLE", 1, 2);
        image["fillPaints"] =
            json!([{"type":"IMAGE","image":{"dataRef":"missing-ref"},"imageScaleMode":"FILL"}]);
        changes.push(image);
        assert!(
            doc_with(changes)
                .unwrap_err()
                .to_string()
                .contains("image resource missing")
        );
    }

    #[test]
    fn tile_authored_tiling_parameters_map() {
        let png_1x1: Vec<u8> = vec![
            0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D, 0x49, 0x48,
            0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00,
            0x00, 0x1F, 0x15, 0xC4, 0x89, 0x00, 0x00, 0x00, 0x0A, 0x49, 0x44, 0x41, 0x54, 0x78,
            0x9C, 0x63, 0x00, 0x01, 0x00, 0x00, 0x05, 0x00, 0x01, 0x0D, 0x0A, 0x2D, 0xB4, 0x00,
            0x00, 0x00, 0x00, 0x49, 0x45, 0x4E, 0x44, 0xAE, 0x42, 0x60, 0x82,
        ];
        let importer = FigImporter {
            display_p3: false,
            futureox_generator: false,
            images: BTreeMap::from([("test".into(), png_1x1.into())]),
            kiwi_blobs: vec![],
            records: &BTreeMap::new(),
        };
        let value = json!({"fillPaints":[{"type":"IMAGE","image":{"dataRef":"test"},"imageScaleMode":"TILE","spacing":96.,"scale":2.5,"rotation":90.,"horizontalAlignment":"CENTER","verticalAlignment":"END"}]});
        importer
            .validate_record(&value)
            .expect("authored tile parameters stay in range");
        let mut notes = Vec::new();
        let paint = importer.paint(&value["fillPaints"][0], &mut notes).unwrap();
        let tile = paint.tile.expect("tile");
        assert_eq!(tile.spacing, [96., 96.]);
        assert_eq!(tile.scale, 2.5);
        assert_eq!(tile.rotation, 90.);
        assert_eq!(tile.alignment, ["center".to_string(), "end".to_string()]);
        assert_eq!(tile.size, [0., 0.]);
        assert!(notes.is_empty(), "{notes:?}");
        let invalid = json!({"fillPaints":[{"type":"IMAGE","image":{"dataRef":"test"},"imageScaleMode":"TILE","scale":0.}]});
        assert!(
            importer
                .validate_record(&invalid)
                .unwrap_err()
                .to_string()
                .contains("out of range")
        );
        let unknown = json!({"fillPaints":[{"type":"IMAGE","image":{"dataRef":"test"},"imageScaleMode":"TILE","horizontalAlignment":"SPACE"}]});
        assert!(
            importer
                .validate_record(&unknown)
                .unwrap_err()
                .to_string()
                .contains("not supported")
        );
        let partial = json!({"fillPaints":[{"type":"IMAGE","image":{"dataRef":"test"},"imageScaleMode":"TILE","spacing":9.,"patternSpacing":{"x":2.}}]});
        importer
            .validate_record(&partial)
            .expect("partial patternSpacing");
        let partial_paint = importer
            .paint(&partial["fillPaints"][0], &mut Vec::new())
            .unwrap();
        assert_eq!(partial_paint.tile.unwrap().spacing, [2., 0.]);
        let textual = json!({"fillPaints":[{"type":"IMAGE","image":{"dataRef":"test"},"imageScaleMode":"TILE","scale":"2.5"}]});
        assert!(
            importer
                .validate_record(&textual)
                .unwrap_err()
                .to_string()
                .contains("not a finite number")
        );
    }

    #[test]
    fn unknown_pattern_tile_type_is_reported_not_guessed() {
        // canvas_with serializes enum members strictly from the schema,
        // so the unknown-member path is exercised through the importer
        // directly.
        let importer = FigImporter {
            display_p3: false,
            futureox_generator: false,
            images: BTreeMap::new(),
            kiwi_blobs: vec![],
            records: &BTreeMap::new(),
        };
        let mut notes = Vec::new();
        let paint = importer
            .paint(
                &json!({
                    "type":"IMAGE","image":{"dataRef":"missing-ref"},
                    "imageScaleMode":"TILE","patternTileType":"HEXAGONAL_MYSTIC"
                }),
                &mut notes,
            )
            .unwrap();
        let tile = paint.tile.as_ref().unwrap();
        assert_eq!(tile.mode, crate::pattern_fill::GRID);
        assert!(
            notes
                .iter()
                .any(|s| s.contains("patternTileType=HEXAGONAL_MYSTIC")),
            "{notes:?}"
        );
    }

    #[test]
    fn text_case_full_enum_maps() {
        let importer = FigImporter {
            display_p3: false,
            futureox_generator: false,
            images: BTreeMap::new(),
            kiwi_blobs: vec![],
            records: &BTreeMap::new(),
        };
        let cases = [
            ("TITLE", crate::font::TextCase::Title),
            ("SMALL_CAPS", crate::font::TextCase::SmallCaps),
            ("SMALL_CAPS_FORCED", crate::font::TextCase::SmallCapsForced),
        ];
        for (wire, want) in cases {
            let mut node = crate::facet::sample_node("n", "text");
            let mut notes = Vec::new();
            importer.import_text(&mut node, &json!({"textCase":wire}), &mut notes);
            assert_eq!(
                node.text_style.as_ref().unwrap().text_case,
                want,
                "wire {wire}"
            );
            assert!(!notes.iter().any(|s| s.contains("textCase")), "{notes:?}");
        }
        // unknown members keep the historical report
        let mut node = crate::facet::sample_node("n", "text");
        let mut notes = Vec::new();
        importer.import_text(&mut node, &json!({"textCase":"WELSH"}), &mut notes);
        assert!(
            notes.iter().any(|s| s.contains("textCase=WELSH")),
            "{notes:?}"
        );
    }

    #[test]
    fn native_image_filters_use_shader_domain_values() {
        let importer = FigImporter {
            display_p3: false,
            futureox_generator: false,
            images: BTreeMap::new(),
            kiwi_blobs: vec![],
            records: &BTreeMap::new(),
        };
        let mut untranslated = Vec::new();
        let paint=importer.paint(&json!({"type":"IMAGE","paintFilter":{
            "contrast":-0.09300000220537186,"vibrance":0.4699999988079071,"exposure":0.23000000417232513
        }}),&mut untranslated).unwrap();
        let adjust = paint.adjust.unwrap();
        assert_eq!(adjust.contrast, -0.09300000220537186);
        assert_eq!(adjust.color, 0.4699999988079071);
        assert_eq!(adjust.exposure, 0.23000000417232513);
        assert!(untranslated.is_empty());
        // detail/vignette/brightness are kiwi PaintFilterMessage members
        // (ordinals 3/6/10): carried into ImageAdjust even though the
        // ported shader math does not consume them yet.
        let carried=importer.paint(&json!({"type":"IMAGE","filterColorAdjust":{"exposure":0,"vignette":0.2,"detail":-0.3,"brightness":0.1}}),&mut untranslated).unwrap();
        let adjust = carried.adjust.expect("carried-only fields preserved");
        assert_eq!(adjust.vignette, 0.2);
        assert_eq!(adjust.detail, -0.3);
        assert_eq!(adjust.brightness, 0.1);
        assert!(
            untranslated.iter().all(|s| !s.contains("vignette")
                && !s.contains("detail")
                && !s.contains("brightness")),
            "{untranslated:?}"
        );
    }

    #[test]
    fn effect_blend_mode_reported_and_shadow_behind_node_carried() {
        let mut changes = canvas_only();
        let mut frame = base_change("FRAME", 1, 2);
        frame["effects"] = json!([
            {"type": "DROP_SHADOW", "radius": 4, "visible": true,
             "blendMode": "MULTIPLY", "showShadowBehindNode": true},
        ]);
        let mut plain = base_change("FRAME", 1, 3);
        plain["effects"] = json!([
            {"type": "DROP_SHADOW", "radius": 4, "visible": true},
        ]);
        changes.push(frame);
        changes.push(plain);
        let doc = doc_with(changes).unwrap();
        let n = node_of(&doc, 1, 2);
        assert_eq!(n.effects.len(), 1);
        assert_eq!(n.effects[0].show_shadow_behind_node, Some(true));
        assert_eq!(n.effects[0].blend, "multiply");
        assert!(source_note(&doc, n, "figUntranslated").is_none());
        assert_eq!(
            node_of(&doc, 1, 3).effects[0].show_shadow_behind_node,
            Some(false)
        );
        assert_eq!(node_of(&doc, 1, 3).effects[0].blend, "normal");
    }

    // ---------------- text variants ----------------

    #[test]
    fn open_type_features_and_variations_map() {
        let mut changes = canvas_only();
        let mut text = base_change("TEXT", 1, 2);
        text["textData"] = json!({"characters": "fi"});
        text["toggledOnOTFeatures"] = json!(["LIGA", "CALT"]);
        text["toggledOffOTFeatures"] = json!(["DLIG"]);
        // 'wght' (0x77676874) stays reserved; 'slnt' (0x736c6e74) maps
        text["fontVariations"] = json!([
            {"axisTag": 0x77676874, "value": 700.},
            {"axisTag": 0x736c6e74, "value": -8.},
        ]);
        changes.push(text);
        let doc = doc_with(changes).unwrap();
        let style = node_of(&doc, 1, 2).text_style.as_ref().unwrap();
        assert_eq!(style.features, vec!["liga", "calt", "-dlig"]);
        assert_eq!(style.variations.len(), 1);
        assert_eq!(style.variations[0].tag, "slnt");
        assert!((style.variations[0].value + 8.).abs() < 1e-9);
        assert!(doc.validate().is_ok(), "{:?}", doc.validate().err());
    }

    #[test]
    fn text_align_vertical_maps_onto_schema20() {
        let mut changes = canvas_only();
        let mut text = base_change("TEXT", 1, 2);
        text["textData"] = json!({"characters": "Hi"});
        text["textAlignVertical"] = json!("CENTER");
        changes.push(text);
        let doc = doc_with(changes).unwrap();
        assert_eq!(
            node_of(&doc, 1, 2)
                .text_style
                .as_ref()
                .unwrap()
                .vertical_align,
            "center"
        );
        assert!(doc.schema_version >= 20, "{}", doc.schema_version);
        assert!(source_note(&doc, node_of(&doc, 1, 2), "figUntranslated").is_none());

        let mut bottom = canvas_only();
        let mut lower = base_change("TEXT", 1, 2);
        lower["textData"] = json!({"characters": "Hi"});
        lower["textAlignVertical"] = json!("BOTTOM");
        bottom.push(lower);
        assert_eq!(
            node_of(&doc_with(bottom).unwrap(), 1, 2)
                .text_style
                .as_ref()
                .unwrap()
                .vertical_align,
            "bottom"
        );
    }

    #[test]
    fn rust_code_block_language_maps() {
        let mut changes = canvas_only();
        let mut code = base_change("CODE_BLOCK", 1, 2);
        code["codeBlockLanguage"] = json!("RUST");
        code["textData"] = json!({"characters": "fn main() {}"});
        changes.push(code);
        let doc = doc_with(changes).unwrap();
        assert_eq!(
            node_of(&doc, 1, 2)
                .board
                .as_ref()
                .unwrap()
                .language
                .as_deref(),
            Some("rust")
        );
        assert!(doc.validate().is_ok(), "{:?}", doc.validate().err());
    }

    #[test]
    fn node_level_decoration_covers_plain_text() {
        let mut changes = canvas_only();
        let mut text = base_change("TEXT", 1, 2);
        text["textData"] = json!({"characters": "note"});
        text["textDecoration"] = json!("UNDERLINE");
        changes.push(text);
        let doc = doc_with(changes).unwrap();
        let runs = &node_of(&doc, 1, 2).text_runs;
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].start, 0);
        assert_eq!(runs[0].end, 4);
        assert!(runs[0].underline);
        assert!(!source_note(&doc, node_of(&doc, 1, 2), "figUntranslated").is_some());
    }

    // ---------------- component properties (doc 21 P2-14) ----------------

    #[test]
    fn symbol_component_key_and_prop_defs_map() {
        let mut changes = canvas_only();
        let mut symbol = base_change("SYMBOL", 1, 2);
        symbol["componentPropDefs"] = json!([{"id":guid(1,8),"name":"Shown","type":"BOOL","initialValue":{"boolValue":true}}]);
        changes.push(symbol);
        let doc = doc_with(changes).unwrap();
        let property = &node_of(&doc, 1, 2).component.as_ref().unwrap().properties["fig-1-8"];
        assert_eq!(property.name, "Shown");
        assert_eq!(property.default_value, json!(true));
        assert!(
            property.unbound,
            "an unbound definition is preserved without inventing a target"
        );
    }

    #[test]
    fn instance_prop_assignments_map_to_property_values() {
        let mut changes = canvas_only();
        changes.push(base_change("SYMBOL", 1, 2));
        let mut instance = base_change("INSTANCE", 1, 5);
        instance["symbolData"] = json!({"symbolID":guid(1,2)});
        instance["componentPropAssignments"] =
            json!([{"defID":guid(1,8),"value":{"boolValue":true}}]);
        changes.push(instance);
        let doc = doc_with(changes).unwrap();
        assert!(node_of(&doc, 1, 5).instance.is_some());
        let notes = doc
            .design_system
            .as_ref()
            .and_then(|system| system.sketch_containers.get("figDocument"))
            .and_then(|receipt| receipt.get("notes"))
            .and_then(Value::as_array)
            .map(|notes| {
                notes
                    .iter()
                    .filter_map(Value::as_str)
                    .collect::<Vec<_>>()
                    .join("\n")
            })
            .unwrap_or_default();
        assert!(
            notes.contains("property assignment fig-1-8"),
            "unknown assignments are reported, not a whole-file reject: {notes}"
        );
    }

    // ---------------- issue #1526 fidelity regressions ----------------

    #[test]
    fn image_crop_transform_inverts_node_to_uv_and_renders_cropped_quadrant() {
        // Build a 2x2 PNG with distinct RGB quadrants:
        // (0,0)=red, (1,0)=green, (0,1)=blue, (1,1)=yellow.
        let mut png_bytes = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut png_bytes, 2, 2);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            let mut writer = encoder.write_header().unwrap();
            writer
                .write_image_data(&[
                    255, 0, 0, 255, 0, 255, 0, 255, // top row
                    0, 0, 255, 255, 255, 255, 0, 255, // bottom row
                ])
                .unwrap();
        }
        let mut changes = canvas_only();
        let mut rect = base_change("RECTANGLE", 1, 2);
        rect["size"] = json!({"x": 20., "y": 20.});
        // Figma's CROP transform maps normalized node [0,1]^2 -> image UV [0.5..1.0, 0.5..1.0] (yellow quadrant).
        rect["fillPaints"] = json!([{
            "type": "IMAGE",
            "image": {"dataRef": "quad-ref"},
            "imageScaleMode": "CROP",
            "transform": {"m00": 0.5, "m01": 0.0, "m02": 0.5,
                          "m10": 0.0, "m11": 0.5, "m12": 0.5}
        }]);
        changes.push(rect);
        let doc = document_from_canvas(
            &json!({"nodeChanges": changes}),
            BTreeMap::from([("quad-ref".into(), png_bytes)]),
            Vec::new(),
        )
        .unwrap();
        doc.validate().unwrap();
        let paint = &node_of(&doc, 1, 2).fills[0];
        assert_eq!(paint.fit, "stretch");
        let inv = paint.transform.expect("inverted UV->node transform");
        assert!((inv.0[0] - 2.0).abs() < 1e-6);
        assert!((inv.0[3] - 2.0).abs() < 1e-6);
        assert!((inv.0[4] + 1.0).abs() < 1e-6);
        assert!((inv.0[5] + 1.0).abs() < 1e-6);

        let mut engine = crate::Engine::new();
        engine
            .load_document(&serde_json::to_string(&doc).unwrap())
            .unwrap();
        let opts: crate::renderer::RenderOptions = serde_json::from_value(json!({
            "pageId": doc.pages[0].id,
            "width": 20,
            "height": 20,
            "transparent": true,
            "view": {"x": 0, "y": 0, "zoom": 1}
        }))
        .unwrap();
        let rgba = engine.render(&opts).unwrap();
        let center = &rgba[(10 * 20 + 10) * 4..(10 * 20 + 10) * 4 + 4];
        assert_eq!(
            center,
            &[255, 255, 0, 255],
            "cropped bottom-right quadrant must be yellow"
        );
        let reopened = import_fig_native(&export_fig(&doc).unwrap()).unwrap();
        engine
            .load_document(&serde_json::to_string(&reopened).unwrap())
            .unwrap();
        let options = crate::renderer::RenderOptions {
            page_id: reopened.pages[0].id.clone(),
            ..opts
        };
        assert_eq!(
            engine.render(&options).unwrap(),
            rgba,
            "the entire cropped region survives .fig export"
        );
    }

    #[test]
    fn show_shadow_behind_node_knocks_out_translucent_interior_only_when_false() {
        let make_doc = |behind: Option<bool>| {
            let mut changes = canvas_only();
            let mut rect = base_change("RECTANGLE", 1, 2);
            rect["size"] = json!({"x": 40., "y": 40.});
            rect["fillPaints"] = json!([{
                "type": "SOLID",
                "color": {"r": 1.0, "g": 1.0, "b": 1.0, "a": 0.2}
            }]);
            let mut fx = json!({
                "type": "DROP_SHADOW",
                "color": {"r": 0.0, "g": 0.0, "b": 0.0, "a": 0.8},
                "offset": {"x": 0.0, "y": 0.0},
                "radius": 8.0,
                "spread": 0.0,
                "visible": true
            });
            if let Some(flag) = behind {
                fx["showShadowBehindNode"] = json!(flag);
            }
            rect["effects"] = json!([fx]);
            changes.push(rect);
            doc_with(changes).unwrap()
        };

        let render_center = |doc: &Document| -> [u8; 4] {
            doc.validate().unwrap();
            let mut engine = crate::Engine::new();
            engine
                .load_document(&serde_json::to_string(doc).unwrap())
                .unwrap();
            let opts: crate::renderer::RenderOptions = serde_json::from_value(json!({
                "pageId": doc.pages[0].id,
                "width": 60,
                "height": 60,
                "transparent": true,
                "view": {"x": 10, "y": 10, "zoom": 1}
            }))
            .unwrap();
            let rgba = engine.render(&opts).unwrap();
            let idx = (30 * 60 + 30) * 4;
            [rgba[idx], rgba[idx + 1], rgba[idx + 2], rgba[idx + 3]]
        };

        let knocked_doc = make_doc(Some(false));
        let behind_doc = make_doc(Some(true));
        let default_fig_doc = make_doc(None);
        assert_eq!(
            node_of(&default_fig_doc, 1, 2).effects[0].show_shadow_behind_node,
            Some(false)
        );

        let knocked_px = render_center(&knocked_doc);
        let behind_px = render_center(&behind_doc);
        let default_px = render_center(&default_fig_doc);
        assert_eq!(
            knocked_px, default_px,
            "FIG default omits showShadowBehindNode => false"
        );
        // Knocked-out center should only have the 20% white fill (~alpha 51, bright RGB ~255),
        // whereas showShadowBehindNode=true composites 20% white over the dark black shadow (~[155,155,155,84])!
        assert!(
            knocked_px[3] <= 55 && knocked_px[0] >= 250,
            "expected pure 20% white fill when shadow is knocked out, got {knocked_px:?}"
        );
        assert!(
            behind_px[3] >= 75 && behind_px[0] < 180,
            "expected dark shadow visible behind translucent fill when showShadowBehindNode=true, got {behind_px:?}"
        );
    }

    #[test]
    fn noise_effects_and_per_effect_blend_modes_import_and_render() {
        let importer = FigImporter {
            display_p3: false,
            futureox_generator: false,
            images: BTreeMap::new(),
            kiwi_blobs: vec![],
            records: &BTreeMap::new(),
        };
        let raw = json!({
            "type": "RECTANGLE",
            "size": {"x": 32., "y": 32.},
            "fillPaints": [{"type": "SOLID", "color": {"r": 0.5, "g": 0.5, "b": 0.5, "a": 1.0}}],
            "effects": [
                {
                    "type": "NOISE",
                    "noiseType": "DUOTONE",
                    "density": 0.75,
                    "noiseSize": {"x": 2.0, "y": 2.0},
                    "opacity": 0.15,
                    "color": {"r": 1.0, "g": 0.0, "b": 0.0, "a": 0.8},
                    "secondaryColor": {"r": 0.0, "g": 0.0, "b": 1.0, "a": 0.9},
                    "blendMode": "OVERLAY",
                    "seed": 42,
                    "visible": true
                },
                {
                    "type": "DROP_SHADOW",
                    "color": {"r": 0.8, "g": 0.2, "b": 0.1, "a": 0.9},
                    "offset": {"x": 4.0, "y": 4.0},
                    "radius": 2.0,
                    "blendMode": "PLUS_DARKER",
                    "showShadowBehindNode": false,
                    "visible": true
                }
            ]
        });
        importer.validate_record(&raw).unwrap();
        let canvas = json!({
            "nodeChanges": [
                {"guid": guid(0, 0), "type": "DOCUMENT"},
                {"guid": guid(0, 1), "type": "CANVAS", "name": "Page 1",
                 "parentIndex": {"guid": guid(0, 0), "position": "!"}},
                {
                    "guid": guid(1, 2),
                    "type": "RECTANGLE",
                    "name": "Noisy",
                    "parentIndex": {"guid": guid(0, 1), "position": "!"},
                    "size": {"x": 32., "y": 32.},
                    "fillPaints": raw["fillPaints"],
                    "effects": raw["effects"]
                }
            ]
        });
        let doc = document_from_canvas(&canvas, BTreeMap::new(), Vec::new()).unwrap();
        doc.validate().unwrap();
        assert!(doc.schema_version >= 13);
        let n = node_of(&doc, 1, 2);
        assert_eq!(n.effects.len(), 2);
        assert_eq!(n.effects[0].kind, "noise");
        assert_eq!(n.effects[0].blend, "overlay");
        assert!((n.effects[0].opacity - 0.9).abs() < 1e-6);
        let np = n.effects[0].noise.as_ref().expect("noise params");
        assert_eq!(np.mode, "duotone");
        assert!((np.density - 0.75).abs() < 1e-6);
        assert_eq!(np.noise_size, [2.0, 2.0]);
        assert!(np.secondary_color.is_some());
        assert_eq!(np.seed, Some(42));
        assert_eq!(n.effects[1].kind, "shadow");
        assert_eq!(n.effects[1].blend, "plus-darker");

        let mut engine = crate::Engine::new();
        engine
            .load_document(&serde_json::to_string(&doc).unwrap())
            .unwrap();
        let opts: crate::renderer::RenderOptions = serde_json::from_value(json!({
            "pageId": doc.pages[0].id,
            "width": 44,
            "height": 44,
            "transparent": false,
            "view": {"x": 2, "y": 2, "zoom": 1}
        }))
        .unwrap();
        let rgba = engine.render(&opts).unwrap();
        // Interior pixels across the 32x32 shape should vary due to 75% duotone overlay noise.
        let mut unique = std::collections::BTreeSet::new();
        for y in 6..26 {
            for x in 6..26 {
                let i = (y * 44 + x) * 4;
                unique.insert([rgba[i], rgba[i + 1], rgba[i + 2]]);
            }
        }
        assert!(
            unique.len() > 3,
            "duotone noise must modulate interior pixels: {unique:?}"
        );
    }

    #[test]
    fn mixed_runs_inherit_base_text_decoration_and_preserve_explicit_none() {
        let mut changes = canvas_only();
        let mut text = base_change("TEXT", 1, 2);
        // "AB CD EF":
        // "AB" -> styleID 0 (gap, inherits UNDERLINE)
        // " CD " -> styleID 1 (bold override without textDecoration, inherits UNDERLINE)
        // "EF" -> styleID 2 (explicit textDecoration: "NONE", clears underline)
        text["textDecoration"] = json!("UNDERLINE");
        text["textData"] = json!({
            "characters": "AB CD EF",
            "characterStyleIDs": [0, 0, 1, 1, 1, 1, 2, 2],
            "styleOverrideTable": [
                {"styleID": 1, "fontName": {"family": "Inter", "style": "Bold", "postscript": "Inter-Bold"}},
                {"styleID": 2, "textDecoration": "NONE", "fontSize": 18.0}
            ]
        });
        changes.push(text);
        let doc = document_from_canvas(
            &json!({"nodeChanges": changes}),
            BTreeMap::new(),
            Vec::new(),
        )
        .unwrap();
        doc.validate().unwrap();
        let runs = &node_of(&doc, 1, 2).text_runs;
        assert_eq!(runs.len(), 3, "{runs:?}");
        assert_eq!(
            (runs[0].start, runs[0].end, runs[0].underline),
            (0, 2, true)
        );
        assert_eq!(
            (
                runs[1].start,
                runs[1].end,
                runs[1].underline,
                runs[1].weight
            ),
            (2, 6, true, Some(700.0))
        );
        assert_eq!(
            (
                runs[2].start,
                runs[2].end,
                runs[2].underline,
                runs[2].font_size
            ),
            (6, 8, false, Some(18.0))
        );
    }

    #[test]
    fn max_lines_ending_truncation_clamps_lines_and_keeps_text_editable() {
        let mut changes = canvas_only();
        let mut text = base_change("TEXT", 1, 2);
        text["size"] = json!({"x": 60., "y": 200.});
        text["fontSize"] = json!(16.0);
        text["textAutoResize"] = json!("HEIGHT");
        text["textTruncation"] = json!("ENDING");
        text["maxLines"] = json!(2);
        text["textData"] = json!({
            "characters": "Alpha line one\nBravo line two\nCharlie line three\nDelta line four"
        });
        changes.push(text);
        let doc = document_from_canvas(
            &json!({"nodeChanges": changes}),
            BTreeMap::new(),
            Vec::new(),
        )
        .unwrap();
        doc.validate().unwrap();
        assert!(doc.schema_version >= 37);
        let n = node_of(&doc, 1, 2);
        assert_eq!(
            n.text,
            "Alpha line one\nBravo line two\nCharlie line three\nDelta line four"
        );
        let style = n.text_style.as_ref().unwrap();
        assert_eq!(style.truncation, "ending");
        assert_eq!(style.max_lines, Some(2));
        assert!(source_note(&doc, n, "figUntranslated").is_none());

        let mut fonts = crate::font::Fonts::new();
        fonts
            .load(
                &std::fs::read(concat!(
                    env!("CARGO_MANIFEST_DIR"),
                    "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
                ))
                .unwrap(),
            )
            .unwrap();
        let laid_out = fonts.node_layout(n, Some(n.width)).unwrap();
        assert_eq!(laid_out.lines.len(), 2, "maxLines=2 must clamp to 2 lines");
        let mut unclamped = n.clone();
        unclamped.text_style.as_mut().unwrap().max_lines = None;
        let full_layout = fonts
            .node_layout(&unclamped, Some(unclamped.width))
            .unwrap();
        assert!(
            full_layout.lines.len() >= 4,
            "without maxLines it wraps into 4+ lines"
        );
        assert!(
            laid_out.glyphs.len() < full_layout.glyphs.len(),
            "maxLines=2 truncation replaces overflow with ellipsis"
        );
    }

    #[test]
    fn issue_2039_blob_lookup_never_truncates_u64_index() {
        let mut changes = canvas_only();
        let mut vector = base_change("VECTOR", 1, 2);
        vector["size"] = json!({"x": 40.0, "y": 40.0});
        vector["vectorData"] = json!({
            "vectorNetworkBlob": u64::from(u32::MAX) + 1
        });
        changes.push(vector);
        // Supply blob 0 (valid vector network header: 0 vertices, 0 segments, 0 regions) so
        // a buggy `as usize` truncation on 32-bit/wasm32 would silently resolve blob 0.
        let valid_blob0 = vec![0u8; 12];
        let err = document_from_canvas(
            &json!({"nodeChanges": changes}),
            BTreeMap::new(),
            vec![valid_blob0],
        )
        .expect_err("out-of-range blob index must fail closed");
        assert!(
            matches!(err, Error::Malformed(_)),
            "expected Malformed for out-of-range blob, got {err:?}"
        );

        let imp = FigImporter {
            display_p3: false,
            futureox_generator: false,
            images: BTreeMap::new(),
            kiwi_blobs: vec![vec![1, 2, 3]],
            records: &BTreeMap::new(),
        };
        assert_eq!(imp.kiwi_blob(0), Some(&[1u8, 2, 3][..]));
        assert_eq!(imp.kiwi_blob(u64::from(u32::MAX) + 1), None);
        assert_eq!(imp.kiwi_blob(u64::MAX), None);
    }

    #[test]
    fn issue_2763_fig_board_text_children_render_and_export_fails_closed() {
        let mut changes = canvas_only();
        let mut code = base_change("CODE_BLOCK", 1, 2);
        code["size"] = json!({"x": 240.0, "y": 100.0});
        code["codeBlockLanguage"] = json!("RUST");
        code["textData"] = json!({"characters": "fn main() { let x = 42; }"});
        changes.push(code);
        let mut sticky = base_change("STICKY", 1, 3);
        sticky["size"] = json!({"x": 200.0, "y": 120.0});
        sticky["textData"] = json!({"characters": "Hello sticky"});
        sticky["fillPaints"] =
            json!([{"type": "SOLID", "color": {"r": 1.0, "g": 0.95, "b": 0.64, "a": 1.0}}]);
        changes.push(sticky);
        let mut shape = base_change("SHAPE_WITH_TEXT", 1, 4);
        shape["size"] = json!({"x": 160.0, "y": 100.0});
        shape["shapeWithTextType"] = json!("SQUARE");
        shape["textData"] = json!({"characters": "Step 1"});
        changes.push(shape);

        let doc = doc_with(changes).unwrap();
        doc.validate().unwrap();
        for (local_id, expected_text) in [
            (2, "fn main() { let x = 42; }"),
            (3, "Hello sticky"),
            (4, "Step 1"),
        ] {
            let parent = node_of(&doc, 1, local_id);
            let text_child = parent
                .children
                .iter()
                .filter_map(|cid| doc.nodes.get(cid))
                .find(|c| c.kind == "text")
                .expect("board node must synthesize a visible text child");
            assert_eq!(text_child.text, expected_text);
            assert!(!text_child.fills.is_empty());
        }
        // Code block text child gets syntax highlight runs immediately.
        let code_parent = node_of(&doc, 1, 2);
        assert_eq!(code_parent.kind, "frame");
        let code_child = doc.nodes[&code_parent.children[0]].clone();
        assert!(
            code_child
                .text_runs
                .iter()
                .any(|r| r.color.as_deref() == Some("#ff7b72")),
            "code block child must receive Rust syntax highlighting: {:?}",
            code_child.text_runs
        );

        // .fig export must fail closed on whiteboard board content (never silently strip).
        let err = crate::fig::export_fig(&doc).expect_err("export_fig must reject board nodes");
        assert!(matches!(err, Error::Unsupported(_)), "got {err:?}");

        // .fig export must also fail closed on connector nodes (never silently strip).
        let mut conn_changes = canvas_only();
        let mut conn = base_change("CONNECTOR", 1, 2);
        conn["connectorLineStyle"] = json!("ELBOWED");
        conn["connectorStart"] = json!({"position": {"x": 0.0, "y": 0.0}, "magnet": "NONE"});
        conn["connectorEnd"] = json!({"position": {"x": 100.0, "y": 40.0}, "magnet": "NONE"});
        conn_changes.push(conn);
        let conn_doc = doc_with(conn_changes).unwrap();
        let err = crate::fig::export_fig(&conn_doc).expect_err("export_fig must reject connectors");
        assert!(matches!(err, Error::Unsupported(_)), "got {err:?}");
    }

    #[test]
    fn issue_2238_code_layer_and_shader_fill_emit_structured_content_free_diagnostics() {
        let mut plain_changes = canvas_only();
        let mut plain_rect = base_change("RECTANGLE", 1, 2);
        plain_rect["size"] = json!({"x": 100.0, "y": 50.0});
        plain_rect["fillPaints"] = json!([
            {"type": "SOLID", "visible": true, "opacity": 1.0, "color": {"r": 0.2, "g": 0.4, "b": 0.8, "a": 1.0}}
        ]);
        plain_changes.push(plain_rect);
        let plain_doc = document_from_canvas(
            &json!({"nodeChanges": plain_changes}),
            BTreeMap::new(),
            Vec::new(),
        )
        .unwrap();
        plain_doc.validate().unwrap();
        let plain_receipt = plain_doc
            .design_system
            .as_ref()
            .and_then(|s| s.sketch_containers.get("figDocument"))
            .unwrap();
        assert!(
            plain_receipt.get("diagnostics").is_none(),
            "regular .fig import must emit zero unsupported_feature diagnostics"
        );

        let mut changes = canvas_only();
        let mut code_layer = base_change("CODE_LAYER", 1, 10);
        code_layer["name"] = json!("SECRET_CODE_COMPONENT_NAME");
        code_layer["size"] = json!({"x": 240.0, "y": 120.0});
        code_layer["codeLayerSource"] =
            json!("export default function SecretComponent() { return 'DO_NOT_LEAK_PAYLOAD'; }");
        changes.push(code_layer);

        let mut frame_with_code_meta = base_change("FRAME", 1, 11);
        frame_with_code_meta["size"] = json!({"x": 200.0, "y": 100.0});
        frame_with_code_meta["codeLayer"] = json!({"entry": "/private/secret/component.tsx"});
        frame_with_code_meta["fillPaints"] = json!([
            {"type": "SHADER", "visible": true, "opacity": 1.0, "shaderCode": "fn fs_main() -> vec4<f32> { /* SECRET_WGSL */ }"},
            {"type": "SHADER_FILL", "visible": true, "opacity": 0.8},
            {"type": "SOLID", "visible": true, "opacity": 1.0, "color": {"r": 1.0, "g": 0.0, "b": 0.0, "a": 1.0}}
        ]);
        changes.push(frame_with_code_meta);

        let doc = document_from_canvas(
            &json!({"nodeChanges": changes}),
            BTreeMap::new(),
            Vec::new(),
        )
        .unwrap();
        doc.validate().unwrap();

        let receipt = doc
            .design_system
            .as_ref()
            .and_then(|s| s.sketch_containers.get("figDocument"))
            .unwrap();
        let diagnostics = receipt
            .get("diagnostics")
            .and_then(Value::as_array)
            .expect("expected structured diagnostics array");
        assert_eq!(diagnostics.len(), 2);
        assert_eq!(
            diagnostics[0],
            json!({"code": "unsupported_feature", "feature": "figma_code_layer", "count": 2})
        );
        assert_eq!(
            diagnostics[1],
            json!({"code": "unsupported_feature", "feature": "figma_shader_fill", "count": 2})
        );
        let serialized = serde_json::to_string(diagnostics).unwrap();
        assert!(!serialized.contains("SECRET_CODE_COMPONENT_NAME"));
        assert!(!serialized.contains("DO_NOT_LEAK_PAYLOAD"));
        assert!(!serialized.contains("SECRET_WGSL"));
        assert!(!serialized.contains("/private/secret"));

        let frame_node = node_of(&doc, 1, 11);
        assert_eq!(
            frame_node.fills.len(),
            1,
            "shader paints must be dropped without silent solid fallback"
        );
        assert_eq!(frame_node.fills[0].kind, "solid");
        assert!(
            source_note(&doc, frame_node, "figUntranslated")
                .unwrap_or_default()
                .contains("unsupported_feature:figma_shader_fill")
        );
        let code_node = node_of(&doc, 1, 10);
        assert!(
            source_note(&doc, code_node, "figUntranslated")
                .unwrap_or_default()
                .contains("unsupported_feature:figma_code_layer")
        );
    }
}

#[test]
fn start_and_end_markers_round_trip_through_endpoint_vertex_styles() {
    let doc: crate::scene::Document = serde_json::from_value(serde_json::json!({
        "schemaVersion": 40,
        "id": "markers",
        "name": "Marker roundtrip",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["v"]}],
        "nodes": {
            "v": {
                "id": "v", "kind": "vector", "width": 120, "height": 80,
                "transform": [1, 0, 0, 1, 12, 8],
                "network": {
                    "vertices": [{"id": "v0", "x": 0, "y": 0}, {"id": "v1", "x": 120, "y": 80}],
                    "edges": [{"id": "e0", "from": "v0", "to": "v1"}],
                    "fillRule": "evenodd"
                },
                "strokes": [{
                    "paint": {"kind": "solid", "color": "#000000"},
                    "width": 2, "align": "center", "cap": "butt",
                    "startMarker": "arrow", "endMarker": "circle"
                }]
            }
        }
    }))
    .unwrap();
    doc.validate().unwrap();
    let reopened = import_fig_native(&export_fig(&doc).unwrap()).unwrap();
    let vector = reopened
        .nodes
        .values()
        .find(|node| node.kind == "vector")
        .expect("vector node");
    assert_eq!(vector.strokes[0].start_marker, crate::stroke::Marker::Arrow);
    assert_eq!(vector.strokes[0].end_marker, crate::stroke::Marker::Circle);
    assert_eq!(vector.strokes[0].cap, "butt");
    // The imported form is itself exportable with the same markers.
    let vector_id = vector.id.clone();
    let again = import_fig_native(&export_fig(&reopened).unwrap()).unwrap();
    let again_vector = again
        .nodes
        .values()
        .find(|node| node.kind == "vector")
        .expect("vector node");
    assert_eq!(again_vector.id, vector_id);
    assert_eq!(
        again_vector.strokes[0].start_marker,
        crate::stroke::Marker::Arrow
    );
    assert_eq!(
        again_vector.strokes[0].end_marker,
        crate::stroke::Marker::Circle
    );
}

#[test]
fn horizontal_double_arrow_lines_promote_to_an_exact_vector_path() {
    let doc: crate::scene::Document = serde_json::from_value(serde_json::json!({
        "schemaVersion": 40,
        "id": "line-markers",
        "name": "Line markers",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["line"]}],
        "nodes": {
            "line": {
                "id": "line", "kind": "line", "width": 120, "height": 0.01,
                "transform": [1, 0, 0, 1, 12, 20],
                "strokes": [{
                    "paint": {"kind": "solid", "color": "#000000"},
                    "width": 2, "cap": "butt",
                    "startMarker": "arrow", "endMarker": "arrow"
                }]
            }
        }
    }))
    .unwrap();
    doc.validate().unwrap();
    let reopened = import_fig_native(&export_fig(&doc).unwrap()).unwrap();
    let node = reopened
        .nodes
        .values()
        .find(|node| node.kind != "page")
        .expect("imported line");
    assert_eq!(node.strokes[0].start_marker, crate::stroke::Marker::Arrow);
    assert_eq!(node.strokes[0].end_marker, crate::stroke::Marker::Arrow);
    assert!(node.network.is_some() || node.vector_geometry.is_some());
}

#[test]
fn closed_paths_keep_their_existing_single_end_marker_export() {
    let doc: crate::scene::Document = serde_json::from_value(serde_json::json!({
            "schemaVersion": 40,
            "id": "closed-marker",
            "name": "Closed marker",
            "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["v"]}],
            "nodes": {
                "v": {
                    "id": "v", "kind": "vector", "width": 80, "height": 80,
                    "network": {
                        "vertices": [{"id": "a", "x": 0, "y": 0}, {"id": "b", "x": 80, "y": 0}, {"id": "c", "x": 40, "y": 80}],
                        "edges": [{"id": "ab", "from": "a", "to": "b"}, {"id": "bc", "from": "b", "to": "c"}, {"id": "ca", "from": "c", "to": "a"}],
                        "fillRule": "nonzero"
                    },
                    "strokes": [{
                        "paint": {"kind": "solid", "color": "#000000"},
                        "width": 2, "cap": "butt", "endMarker": "arrow"
                    }]
                }
            }
        }))
        .unwrap();
    doc.validate().unwrap();
    let reopened = import_fig_native(&export_fig(&doc).unwrap()).unwrap();
    let vector = reopened
        .nodes
        .values()
        .find(|node| node.kind == "vector")
        .expect("vector node");
    assert_eq!(vector.strokes[0].end_marker, crate::stroke::Marker::Arrow);
    assert_eq!(vector.strokes[0].start_marker, crate::stroke::Marker::None);
}

#[test]
fn markers_with_a_round_cap_on_both_ends_stay_fail_closed() {
    let doc: crate::scene::Document = serde_json::from_value(serde_json::json!({
        "schemaVersion": 40,
        "id": "markers-conflict",
        "name": "Marker conflict",
        "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["v"]}],
        "nodes": {
            "v": {
                "id": "v", "kind": "vector", "width": 120, "height": 80,
                "network": {
                    "vertices": [{"id": "v0", "x": 0, "y": 0}, {"id": "v1", "x": 120, "y": 80}],
                    "edges": [{"id": "e0", "from": "v0", "to": "v1"}],
                    "fillRule": "evenodd"
                },
                "strokes": [{
                    "paint": {"kind": "solid", "color": "#000000"},
                    "width": 2, "cap": "round",
                    "startMarker": "arrow", "endMarker": "circle"
                }]
            }
        }
    }))
    .unwrap();
    doc.validate().unwrap();
    let error = crate::fig::export_fig(&doc).expect_err("round cap cannot carry two markers");
    assert!(
        format!("{error:?}").contains("round or square"),
        "{error:?}"
    );
}

// -----------------------------------------------------------------
// wave 1217 — Sketch/FIG layout and text fidelity
// -----------------------------------------------------------------
mod wave_1217 {
    use super::*;
    use crate::facet::sample_node;
    use crate::fig::export::export_fig_owned;
    use crate::font::{TextParagraph, TextRun, TextStyle};
    use crate::layout::{Align, Flow, Layout, SizeMode, Sizing};
    use crate::scene::{Document, Page};
    use serde_json::json;

    fn base_doc() -> Document {
        Document {
            fd_compatibility: None,
            reviews: Vec::new(),
            design_system: None,
            prototype: None,
            schema_version: 38,
            color_management: None,
            raster_profile: None,
            id: "doc-wave-1217".into(),
            name: "Wave 1217".into(),
            pages: vec![Page {
                guides: Vec::new(),
                id: "page-1".into(),
                name: "Main Page".into(),
                children: Vec::new(),
                background: "#ffffff".into(),
                variable_modes: Default::default(),
            }],
            nodes: Default::default(),
            fonts: BTreeMap::new(),
            animations: Vec::new(),
        }
    }

    #[test]
    fn wrapping_stack_keeps_its_line_group_alignment_through_fig() {
        // #3743/#4372: a wrapping FIG stack has one cross alignment and it
        // places the line group directly. Reopening keeps that alignment on
        // `layout.align` without synthesizing a separate Sketch carrier.
        for (align, expected) in [
            (Align::Center, Align::UnsafeCenter),
            (Align::End, Align::UnsafeEnd),
            (Align::Start, Align::Start),
        ] {
            let mut doc = base_doc();
            let mut stack = sample_node("stack", "frame");
            stack.width = 100.;
            stack.height = 130.;
            stack.layout = Some(
                Layout {
                    mode: Flow::Horizontal,
                    gap: 5.,
                    line_gap: 10.,
                    padding: [10., 0., 10., 0.],
                    wrap: true,
                    justify: Align::Start,
                    align,
                    ..Layout::default()
                }
                .into(),
            );
            for (id, size) in [("a", (50., 20.)), ("b", (40., 10.)), ("c", (60., 20.))] {
                let mut child = sample_node(id, "rect");
                child.width = size.0;
                child.height = size.1;
                stack.children.push(id.into());
                doc.nodes.insert(id.into(), child);
            }
            doc.pages[0].children.push("stack".into());
            doc.nodes.insert("stack".into(), stack);

            let reopened = import_fig_native(&export_fig(&doc).unwrap()).unwrap();
            let layout = reopened
                .nodes
                .values()
                .find(|n| n.kind == "frame" && n.layout.is_some())
                .and_then(|n| n.layout.as_ref())
                .expect("stack layout");
            assert!(layout.wrap);
            assert_eq!(layout.align, expected, "align {align:?}");
            assert_eq!(layout.sketch_wrap_alignment, None, "align {align:?}");
        }
    }

    #[test]
    fn fig_export_names_the_line_group_alignment_it_cannot_carry() {
        // #3745: Sketch keeps line-group and per-item alignment apart; FIG
        // cannot. The export must name the setting instead of silently
        // moving every line.
        let mut doc = base_doc();
        let mut stack = sample_node("stack", "frame");
        stack.width = 100.;
        stack.height = 130.;
        stack.layout = Some(
            Layout {
                mode: Flow::Horizontal,
                wrap: true,
                align: Align::Start,
                sketch_wrap_alignment: Some(Align::Center),
                ..Layout::default()
            }
            .into(),
        );
        doc.pages[0].children.push("stack".into());
        doc.nodes.insert("stack".into(), stack);
        let (_, _, notes) = export_fig_owned(doc, None, None).unwrap();
        assert!(
            notes.contains("stack-line-group-alignment-not-expressible-in-fig"),
            "{notes:?}"
        );
    }

    #[test]
    fn fig_export_names_a_fixed_width_that_does_not_wrap() {
        // #3709: FIG has no fixed-width box that refuses to soft-wrap.
        let mut doc = base_doc();
        let mut text = sample_node("txt", "text");
        text.text = "One two three four five six seven".into();
        text.font_size = 25.;
        text.width = 78.;
        text.height = 159.;
        text.sizing = Some(
            Sizing {
                width: SizeMode::Fixed,
                height: SizeMode::Fixed,
                ..Sizing::default()
            }
            .into(),
        );
        text.text_style = Some(
            TextStyle {
                wrap: false,
                ..TextStyle::default()
            }
            .into(),
        );
        doc.pages[0].children.push("txt".into());
        doc.nodes.insert("txt".into(), text.clone());
        let (_, _, notes) = export_fig_owned(doc.clone(), None, None).unwrap();
        assert!(
            notes.contains("text-fixed-width-without-wrap-not-expressible-in-fig"),
            "{notes:?}"
        );
        // The text and its box still round-trip unchanged.
        let reopened = import_fig_native(&export_fig(&doc).unwrap()).unwrap();
        let node = reopened.nodes.values().find(|n| n.kind == "text").unwrap();
        assert_eq!(node.text, "One two three four five six seven");
        assert_eq!((node.width, node.height), (78., 159.));
    }

    #[test]
    fn fig_export_names_sketch_preserve_space_when_hidden_loss() {
        // #3764: FIG cannot keep Sketch's hidden stack-item reservation, so
        // the export must warn instead of silently shrinking the stack.
        for (preserve, expected) in [(true, true), (false, false)] {
            let mut doc = base_doc();
            let mut stack = sample_node("stack", "frame");
            stack.width = 55.;
            stack.height = 30.;
            stack.children = vec!["hidden".into(), "next".into()];
            let mut hidden = sample_node("hidden", "rectangle");
            hidden.visible = false;
            hidden.width = 20.;
            hidden.height = 20.;
            if preserve {
                hidden.bindings.insert(
                    "sketchModernLayout".into(),
                    r#"{"flexItem":{"_class":"MSImmutableFlexItem","alignSelf":5,"preserveSpaceWhenHidden":true}}"#.into(),
                );
            }
            let mut next = sample_node("next", "rectangle");
            next.width = 16.;
            next.height = 20.;
            next.transform.0[4] = 33.;
            doc.nodes.insert("stack".into(), stack);
            doc.nodes.insert("hidden".into(), hidden);
            doc.nodes.insert("next".into(), next);
            doc.pages[0].children.push("stack".into());
            doc.validate().expect("fixture document must validate");
            let (_, _, notes) = export_fig_owned(doc, None, None).unwrap();
            assert_eq!(
                notes.contains("sketch-stack-preserve-space-when-hidden-not-expressible-in-fig"),
                expected,
                "{notes:?}"
            );
        }
    }

    #[test]
    fn sketch_line_box_baseline_survives_a_fig_round_trip() {
        // #3693: the archive retains the source line box so the first
        // baseline does not move on the first cross-format migration.
        for baseline in [
            "sketch-font-leading",
            "sketch-fixed-advance",
            "nearest-point",
        ] {
            let mut doc = base_doc();
            let mut text = sample_node("txt", "text");
            text.text = "Ag 日本語\n設計語 Ag".into();
            text.font_size = 36.;
            text.width = 280.;
            text.height = 190.;
            text.text_style = Some(
                TextStyle {
                    line_height: 1.35,
                    line_height_auto: false,
                    line_height_pixels: Some(49.),
                    line_box_baseline: baseline.into(),
                    wrap: false,
                    ..TextStyle::default()
                }
                .into(),
            );
            doc.pages[0].children.push("txt".into());
            doc.nodes.insert("txt".into(), text);

            let reopened = import_fig_native(&export_fig(&doc).unwrap()).unwrap();
            let node = reopened.nodes.values().find(|n| n.kind == "text").unwrap();
            let style = node.text_style.as_deref().expect("text style");
            assert_eq!(style.line_box_baseline, baseline);
            assert_eq!(style.line_height_pixels, Some(49.));
            assert_eq!(node.text, "Ag 日本語\n設計語 Ag");
        }
    }

    #[test]
    fn paragraph_formatting_survives_a_fig_round_trip() {
        // #3750: per-paragraph spacing, indent and alignment must not
        // collapse onto the layer's uniform paragraph.
        let mut doc = base_doc();
        let mut text = sample_node("txt", "text");
        text.text = "Alpha phrase\nBravo text\nCharlie line".into();
        text.font_size = 20.;
        text.width = 320.;
        text.height = 260.;
        text.text_style = Some(
            TextStyle {
                line_height: 1.2,
                line_height_auto: false,
                line_height_pixels: Some(24.),
                wrap: true,
                ..TextStyle::default()
            }
            .into(),
        );
        for (index, (start, end)) in [(0usize, 13usize), (13, 24), (24, 36)]
            .into_iter()
            .enumerate()
        {
            text.text_runs.push(TextRun {
                start,
                end,
                paragraph: Some(TextParagraph {
                    align: ["start", "center", "end"][index].into(),
                    minimum_line_height: [24., 42., 32.][index],
                    maximum_line_height: [24., 42., 32.][index],
                    spacing: [0., 11., 0.][index],
                    indent: [0., 25., 0.][index],
                    ..TextParagraph::default()
                }),
                ..TextRun::default()
            });
        }
        doc.pages[0].children.push("txt".into());
        doc.nodes.insert("txt".into(), text);

        let archive = export_fig(&doc).unwrap();
        let (wire, _, _) = read_fig(&archive).unwrap();
        let text_row = wire["nodeChanges"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["type"] == "TEXT")
            .unwrap();
        let table = text_row["textData"]["styleOverrideTable"].as_array().unwrap();
        assert_eq!(table.len(), 3, "wire carries per-paragraph pixel line heights");
        for (index, entry) in table.iter().enumerate() {
            assert_eq!(entry["lineHeight"]["units"], "PIXELS");
            assert!(
                (entry["lineHeight"]["value"].as_f64().unwrap() - [24., 42., 32.][index]).abs()
                    < 1e-6
            );
        }
        let reopened = import_fig_native(&archive).unwrap();
        let node = reopened.nodes.values().find(|n| n.kind == "text").unwrap();
        assert_eq!(node.text_runs.len(), 3, "one run per paragraph");
        for (index, run) in node.text_runs.iter().enumerate() {
            // Fixed paragraph line height survives on Futureox reopen via
            // paragraph min/max retention (and as wire pixel lineHeight above).
            let pixels = run
                .paragraph
                .as_ref()
                .and_then(|p| p.fixed_line_height())
                .or_else(|| run.line_height.map(|multiplier| multiplier * node.font_size))
                .expect("line height retained");
            assert!((pixels - [24., 42., 32.][index]).abs() < 1e-6, "{pixels}");
            match run.paragraph.as_ref() {
                Some(paragraph) => {
                    assert_eq!(paragraph.align, ["start", "center", "end"][index]);
                    assert_eq!(paragraph.spacing, [0., 11., 0.][index]);
                    assert_eq!(paragraph.indent, [0., 25., 0.][index]);
                }
                None => assert_eq!(index, 0, "only the layer-default paragraph is absent"),
            }
        }
        let (_, _, notes) = export_fig_owned(doc, None, None).unwrap();
        assert!(
            notes.contains("text-paragraph-line-height-reexpressed-as-segment-line-height"),
            "{notes:?}"
        );
    }

    #[test]
    fn cancelled_fig_export_stops_at_checkpoint() {
        let doc = base_doc();
        let error = crate::render_cancellation::with_probe(|| true, || export_fig(&doc))
            .expect_err("cancelled export must fail closed");
        assert!(
            error.to_string().contains("FIG export cancelled"),
            "{error}"
        );
    }

    #[test]
    fn native_fig_roundtrip_restores_futureox_compound_boolean_hints() {
        let mut doc = base_doc();
        let mut a = crate::facet::sample_node("rect-a", "rectangle");
        a.width = 40.;
        a.height = 40.;
        let mut b = crate::facet::sample_node("rect-b", "rectangle");
        b.transform = Transform([1., 0., 0., 1., 15., 15.]);
        b.width = 40.;
        b.height = 40.;
        let mut nonzero = crate::facet::sample_node("bool-nz", "vector");
        nonzero.width = 55.;
        nonzero.height = 55.;
        nonzero.boolean_operation = Some(crate::boolean::Operation::CompoundNonzero);
        nonzero.children = vec!["rect-a".into(), "rect-b".into()];

        let mut c = crate::facet::sample_node("rect-c", "rectangle");
        c.width = 30.;
        c.height = 30.;
        let mut d = crate::facet::sample_node("rect-d", "rectangle");
        d.transform = Transform([1., 0., 0., 1., 10., 10.]);
        d.width = 30.;
        d.height = 30.;
        let mut evenodd = crate::facet::sample_node("bool-eo", "vector");
        evenodd.transform = Transform([1., 0., 0., 1., 80., 0.]);
        evenodd.width = 40.;
        evenodd.height = 40.;
        evenodd.boolean_operation = Some(crate::boolean::Operation::CompoundEvenodd);
        evenodd.children = vec!["rect-c".into(), "rect-d".into()];

        doc.pages[0].children = vec!["bool-nz".into(), "bool-eo".into()];
        for n in [a, b, nonzero, c, d, evenodd] {
            doc.nodes.insert(n.id.clone(), n);
        }

        let archive = export_fig(&doc).unwrap();
        let reopened = import_fig_native(&archive).unwrap();
        let ops: Vec<_> = reopened
            .nodes
            .values()
            .filter_map(|n| n.boolean_operation)
            .collect();
        assert!(
            ops.contains(&crate::boolean::Operation::CompoundNonzero),
            "expected CompoundNonzero restored, got {ops:?}"
        );
        assert!(
            ops.contains(&crate::boolean::Operation::CompoundEvenodd),
            "expected CompoundEvenodd restored, got {ops:?}"
        );
    }

    #[test]
    fn matching_wrap_sketch_alignment_does_not_warn_but_divergent_still_does() {
        for align in [Align::Center, Align::End] {
            let mut doc = base_doc();
            let mut stack = sample_node("stack", "frame");
            stack.width = 100.;
            stack.height = 130.;
            stack.layout = Some(
                Layout {
                    mode: Flow::Horizontal,
                    gap: 5.,
                    line_gap: 10.,
                    padding: [10., 0., 10., 0.],
                    wrap: true,
                    align,
                    sketch_wrap_alignment: Some(align),
                    ..Layout::default()
                }
                .into(),
            );
            for (id, size) in [("a", (50., 20.)), ("b", (40., 10.)), ("c", (60., 20.))] {
                let mut child = sample_node(id, "rect");
                child.width = size.0;
                child.height = size.1;
                stack.children.push(id.into());
                doc.nodes.insert(id.into(), child);
            }
            doc.pages[0].children.push("stack".into());
            doc.nodes.insert("stack".into(), stack);
            let (_, _, notes) = export_fig_owned(doc, None, None).unwrap();
            assert!(
                !notes.contains("stack-line-group-alignment-not-expressible-in-fig"),
                "align {align:?}: {notes:?}"
            );
        }
        let mut doc = base_doc();
        let mut stack = sample_node("stack", "frame");
        stack.layout = Some(
            Layout {
                mode: Flow::Horizontal,
                wrap: true,
                align: Align::Start,
                sketch_wrap_alignment: Some(Align::Center),
                ..Layout::default()
            }
            .into(),
        );
        doc.pages[0].children.push("stack".into());
        doc.nodes.insert("stack".into(), stack);
        let (_, _, notes) = export_fig_owned(doc, None, None).unwrap();
        assert!(
            notes.contains("stack-line-group-alignment-not-expressible-in-fig"),
            "{notes:?}"
        );
        // Distributed Sketch line alignment still has no FIG stack carrier.
        for alignment in [Align::SpaceAround, Align::SpaceEvenly] {
            let mut doc = base_doc();
            let mut stack = sample_node("stack", "frame");
            stack.layout = Some(
                Layout {
                    mode: Flow::Horizontal,
                    wrap: true,
                    align: Align::Start,
                    sketch_wrap_alignment: Some(alignment),
                    ..Layout::default()
                }
                .into(),
            );
            doc.pages[0].children.push("stack".into());
            doc.nodes.insert("stack".into(), stack);
            let (_, _, notes) = export_fig_owned(doc, None, None).unwrap();
            assert!(
                notes.contains("stack-line-group-alignment-not-expressible-in-fig"),
                "{alignment:?}: {notes:?}"
            );
        }
    }

    #[test]
    fn fig_wrap_center_and_end_import_keeps_cross_fill_without_export_warning() {
        let g = |session: u64, local: u64| json!({"sessionID": session, "localID": local});
        let placed =
            |kind: &str, local: u64, parent: (u64, u64), position: &str, w: f64, h: f64| {
                json!({
                    "guid": g(1, local), "type": kind,
                    "name": format!("{kind}-{local}"),
                    "parentIndex": {"guid": g(parent.0, parent.1), "position": position},
                    "size": {"x": w, "y": h},
                })
            };
        for (counter, expected) in [("CENTER", Align::UnsafeCenter), ("MAX", Align::UnsafeEnd)] {
            let mut frame = placed("FRAME", 2, (0, 1), "!", 200., 400.);
            frame["stackMode"] = json!("HORIZONTAL");
            frame["stackWrap"] = json!("WRAP");
            frame["stackSpacing"] = json!(10.);
            frame["stackCounterSpacing"] = json!(0.);
            frame["stackHorizontalPadding"] = json!(0.);
            frame["stackVerticalPadding"] = json!(0.);
            frame["stackPrimarySizing"] = json!("FIXED");
            frame["stackCounterSizing"] = json!("FIXED");
            frame["stackPrimaryAlignItems"] = json!("MIN");
            frame["stackCounterAlignItems"] = json!(counter);
            let mut first = placed("RECTANGLE", 3, (1, 2), "!", 120., 40.);
            first["stackChildAlignSelf"] = json!("STRETCH");
            let mut second = placed("RECTANGLE", 4, (1, 2), "\"", 120., 20.);
            second["stackChildAlignSelf"] = json!("STRETCH");
            let canvas = json!({"nodeChanges": [
                {"guid": g(0, 0), "type": "DOCUMENT", "name": "Doc"},
                {"guid": g(0, 1), "type": "CANVAS", "name": "Page",
                 "parentIndex": {"guid": g(0, 0), "position": "!"}},
                frame, first, second,
            ]});
            let mut doc = document_from_canvas(&canvas, BTreeMap::new(), vec![]).unwrap();
            let layout = doc.nodes["fig-1-2"].layout.as_ref().unwrap();
            assert_eq!(layout.align, expected, "{counter}");
            assert_eq!(layout.sketch_wrap_alignment, None, "{counter}");
            let (_, _, notes) = export_fig_owned(doc.clone(), None, None).unwrap();
            assert!(
                !notes.contains("stack-line-group-alignment-not-expressible-in-fig"),
                "{counter}: {notes:?}"
            );
            crate::layout::resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
            assert!(
                (doc.nodes["fig-1-3"].height - 200.).abs() < 1e-6,
                "{counter}"
            );
            assert!(
                (doc.nodes["fig-1-4"].height - 200.).abs() < 1e-6,
                "{counter}"
            );
        }
    }

    #[test]
    fn empty_implicit_size_hug_frame_survives_fig_round_trip() {
        let g = |session: u64, local: u64| json!({"sessionID": session, "localID": local});
        let canvas = json!({"nodeChanges": [
            {"guid": g(0, 0), "type": "DOCUMENT", "name": "Doc"},
            {"guid": g(0, 1), "type": "CANVAS", "name": "Page",
             "parentIndex": {"guid": g(0, 0), "position": "!"}},
            {
                "guid": g(1, 2), "type": "FRAME", "name": "Frame 3",
                "parentIndex": {"guid": g(0, 1), "position": "!"},
                "size": {"x": 240., "y": 140.},
                "stackMode": "HORIZONTAL",
                "stackPrimarySizing": "FIXED",
                "stackCounterSizing": "RESIZE_TO_FIT_WITH_IMPLICIT_SIZE",
                "stackHorizontalPadding": 10.,
                "stackVerticalPadding": 10.,
            },
        ]});
        let mut doc = document_from_canvas(&canvas, BTreeMap::new(), vec![]).unwrap();
        let sizing = doc.nodes["fig-1-2"].sizing_value();
        assert_eq!(
            (sizing.width, sizing.height),
            (SizeMode::Fixed, SizeMode::Hug)
        );
        crate::layout::resolve(&mut doc, &crate::font::Fonts::default()).unwrap();
        assert_eq!(
            (doc.nodes["fig-1-2"].width, doc.nodes["fig-1-2"].height),
            (240., 140.)
        );
        let archive = export_fig(&doc).unwrap();
        let files = crate::interop::read_zip_public(&archive).unwrap();
        let decoded = decode_canvas(&files["canvas.fig"]).unwrap();
        let raw = decoded["nodeChanges"]
            .as_array()
            .unwrap()
            .iter()
            .find(|n| n["name"] == "Frame 3")
            .unwrap();
        assert_eq!(
            raw["stackCounterSizing"],
            "RESIZE_TO_FIT_WITH_IMPLICIT_SIZE"
        );
        let mut reopened = import_fig_native(&archive).unwrap();
        crate::layout::resolve(&mut reopened, &crate::font::Fonts::default()).unwrap();
        let frame = reopened
            .nodes
            .values()
            .find(|n| n.name == "Frame 3")
            .unwrap();
        assert_eq!((frame.width, frame.height), (240., 140.));
    }

    #[test]
    fn target_aspect_ratio_round_trips_through_fig_and_validates() {
        let mut doc = base_doc();
        let mut locked = sample_node("locked", "rectangle");
        locked.name = "Locked".into();
        locked.width = 208.;
        locked.height = 104.;
        locked.constrain_proportions = true;
        locked.target_aspect_ratio = Some([100., 50.].into());
        let mut derived = sample_node("derived", "rectangle");
        derived.name = "Derived".into();
        derived.width = 112.;
        derived.height = 67.;
        derived.constrain_proportions = true;
        doc.pages[0]
            .children
            .extend(["locked".into(), "derived".into()]);
        doc.nodes.insert("locked".into(), locked);
        doc.nodes.insert("derived".into(), derived);
        let mut invalid = sample_node("invalid", "rectangle");
        invalid.target_aspect_ratio = Some([0., 50.].into());
        invalid.constrain_proportions = true;
        doc.nodes.insert("invalid".into(), invalid);
        assert!(
            doc.validate().is_err(),
            "non-positive target ratio must reject"
        );
        doc.nodes.remove("invalid");

        let archive = export_fig(&doc).unwrap();
        let files = crate::interop::read_zip_public(&archive).unwrap();
        let decoded = decode_canvas(&files["canvas.fig"]).unwrap();
        let rows = decoded["nodeChanges"].as_array().unwrap();
        let locked_row = rows.iter().find(|n| n["name"] == "Locked").unwrap();
        assert_eq!(
            locked_row["targetAspectRatio"],
            json!({"value": {"x": 100., "y": 50.}})
        );
        assert_eq!(locked_row["proportionsConstrained"], json!(true));
        let derived_row = rows.iter().find(|n| n["name"] == "Derived").unwrap();
        assert_eq!(
            derived_row["targetAspectRatio"],
            json!({"value": {"x": 112., "y": 67.}})
        );
        let reopened = import_fig_native(&archive).unwrap();
        let locked = reopened
            .nodes
            .values()
            .find(|n| n.name == "Locked")
            .unwrap();
        assert_eq!(locked.target_aspect_ratio, Some([100., 50.].into()));
        assert!(locked.constrain_proportions);
        let derived = reopened
            .nodes
            .values()
            .find(|n| n.name == "Derived")
            .unwrap();
        assert_eq!(derived.target_aspect_ratio, Some([112., 67.].into()));

        let g = |session: u64, local: u64| json!({"sessionID": session, "localID": local});
        let canvas = json!({"nodeChanges": [
            {"guid": g(0, 0), "type": "DOCUMENT", "name": "Doc"},
            {"guid": g(0, 1), "type": "CANVAS", "name": "Page",
             "parentIndex": {"guid": g(0, 0), "position": "!"}},
            {"guid": g(1, 2), "type": "RECTANGLE", "name": "Aspect",
             "parentIndex": {"guid": g(0, 1), "position": "!"},
             "size": {"x": 112., "y": 67.},
             "targetAspectRatio": {"value": {"x": 100., "y": 50.}}},
        ]});
        let imported = document_from_canvas(&canvas, BTreeMap::new(), vec![]).unwrap();
        let aspect = imported
            .nodes
            .values()
            .find(|n| n.name == "Aspect")
            .unwrap();
        assert!(aspect.constrain_proportions);
        assert_eq!(aspect.target_aspect_ratio, Some([100., 50.].into()));
    }
}

mod issue_4391 {
    use crate::fig::export::export_fig_owned;
    use crate::scene::Document;
    use serde_json::{Value, json};

    fn gradient_doc(angle: f64) -> Document {
        let doc: Document = serde_json::from_value(json!({
            "schemaVersion": 40,
            "id": "issue-4391-gradient",
            "name": "Gradient",
            "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["grad"]}],
            "nodes": {
                "grad": {
                    "id": "grad", "kind": "rectangle", "name": "Diagonal",
                    "width": 100, "height": 100,
                    "fills": [{
                        "kind": "linear", "color": "#000000", "angle": angle, "opacity": 1,
                        "visible": true, "stops": [
                            {"offset": 0, "color": "#ff0000"},
                            {"offset": 1, "color": "#0000ff"}
                        ]
                    }]
                }
            }
        }))
        .unwrap();
        doc.validate().unwrap();
        doc
    }

    fn exported_gradient_transform(angle: f64) -> Value {
        let bytes = crate::fig::export_fig(&gradient_doc(angle)).unwrap();
        let files = crate::interop::read_zip_public(&bytes).unwrap();
        let decoded = crate::fig::decode_canvas(&files["canvas.fig"]).unwrap();
        decoded["nodeChanges"]
            .as_array()
            .unwrap()
            .iter()
            .find(|node| node["name"] == "Diagonal")
            .unwrap()["fillPaints"][0]["transform"]
            .clone()
    }

    #[test]
    fn linear_gradient_angle_transform_is_normalized_for_all_corners() {
        for angle in [0., 30., 45., 90., 135., 180., 225., 270., 315.] {
            let transform = exported_gradient_transform(angle);
            let m00 = transform["m00"].as_f64().unwrap();
            let m01 = transform["m01"].as_f64().unwrap();
            let m02 = transform["m02"].as_f64().unwrap();
            let rad = angle.to_radians();
            let (sin, cos) = rad.sin_cos();
            let span = cos.abs() + sin.abs();
            for (u, v) in [(0., 0.), (1., 0.), (0., 1.), (1., 1.)] {
                let actual = m00 * u + m01 * v + m02;
                let expected = ((u - 0.5) * cos + (v - 0.5) * sin) / span + 0.5;
                assert!(
                    (actual - expected).abs() < 1e-6,
                    "angle {angle} corner ({u},{v}): {actual} != {expected}"
                );
            }
            if angle == 45. {
                let corners =
                    [(0., 0.), (1., 0.), (0., 1.), (1., 1.)].map(|(u, v)| m00 * u + m01 * v + m02);
                let min = corners.into_iter().fold(f64::INFINITY, f64::min);
                let max = corners.into_iter().fold(f64::NEG_INFINITY, f64::max);
                assert!(
                    (min - 0.).abs() < 1e-6 && (max - 1.).abs() < 1e-6,
                    "{corners:?}"
                );
            }
        }
        let identity = exported_gradient_transform(0.);
        for (key, value) in [
            ("m00", 1.),
            ("m01", 0.),
            ("m02", 0.),
            ("m10", 0.),
            ("m11", 1.),
            ("m12", 0.),
        ] {
            assert!(
                (identity[key].as_f64().unwrap() - value).abs() < 1e-12,
                "{identity}"
            );
        }
        let ninety = exported_gradient_transform(90.);
        for (key, value) in [
            ("m00", 0.),
            ("m01", 1.),
            ("m02", 0.),
            ("m10", -1.),
            ("m11", 0.),
            ("m12", 1.),
        ] {
            assert!(
                (ninety[key].as_f64().unwrap() - value).abs() < 1e-12,
                "{ninety}"
            );
        }
    }

    fn binding_doc() -> Document {
        let doc: Document = serde_json::from_value(json!({
            "schemaVersion": 40,
            "id": "issue-4391-bindings",
            "name": "Bindings",
            "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["card"]}],
            "designSystem": {
                "collections": {"theme": {"name": "Theme", "modes": ["Default"], "defaultMode": "Default"}},
                "activeModes": {"theme": "Default"},
                "variables": {
                    "stopColor": {"name": "Stop Color", "kind": "color", "collection": "theme", "values": {"Default": "#ff0000"}},
                    "fillOpacity": {"name": "Fill Opacity", "kind": "number", "collection": "theme", "values": {"Default": 0.5}},
                    "effectColor": {"name": "Effect Color", "kind": "color", "collection": "theme", "values": {"Default": "#112233"}},
                    "effectRadius": {"name": "Effect Radius", "kind": "number", "collection": "theme", "values": {"Default": 8}}
                }
            },
            "nodes": {
                "card": {
                    "id": "card", "kind": "rectangle", "name": "Bound",
                    "width": 120, "height": 80,
                    "fills": [{
                        "kind": "linear", "color": "#000000", "angle": 0, "opacity": 0.5,
                        "visible": true,
                        "stops": [
                            {"offset": 0, "color": "#ff0000"},
                            {"offset": 1, "color": "#0000ff"}
                        ]
                    }],
                    "effects": [{
                        "kind": "shadow", "color": "#112233", "opacity": 0.5,
                        "radius": 8, "visible": true
                    }],
                    "bindings": {
                        "fills.0.stops.0.color": "stopColor",
                        "fills.0.opacity": "fillOpacity",
                        "effects.0.color": "effectColor",
                        "effects.0.radius": "effectRadius"
                    }
                }
            }
        }))
        .unwrap();
        doc.validate().unwrap();
        doc
    }

    fn variable_guid(tree: &Value, name: &str) -> Value {
        tree["nodeChanges"]
            .as_array()
            .unwrap()
            .iter()
            .find(|node| node["type"] == "VARIABLE" && node["name"] == name)
            .unwrap()["guid"]
            .clone()
    }

    #[test]
    fn node_paint_and_effect_variable_bindings_are_encoded_and_restored() {
        let doc = binding_doc();
        let (bytes, _, notes) = export_fig_owned(doc, None, None).unwrap();
        assert!(
            !notes.contains("paint-variable-binding-not-expressible-in-fig"),
            "{notes:?}"
        );
        let (tree, _, _) = crate::fig::read_fig(&bytes).unwrap();
        let node = tree["nodeChanges"]
            .as_array()
            .unwrap()
            .iter()
            .find(|node| node["name"] == "Bound")
            .unwrap();
        let paint = &node["fillPaints"][0];
        assert_eq!(
            paint["opacityVar"]["value"]["alias"]["guid"],
            variable_guid(&tree, "Fill Opacity")
        );
        assert_eq!(
            paint["stopsVar"][0]["colorVar"]["value"]["alias"]["guid"],
            variable_guid(&tree, "Stop Color")
        );
        let effect = &node["effects"][0];
        assert_eq!(
            effect["colorVar"]["value"]["alias"]["guid"],
            variable_guid(&tree, "Effect Color")
        );
        assert_eq!(
            effect["radiusVar"]["value"]["alias"]["guid"],
            variable_guid(&tree, "Effect Radius")
        );
        let reopened = crate::fig::import_fig_native(&bytes).unwrap();
        reopened.validate().unwrap();
        let restored = reopened
            .nodes
            .values()
            .find(|node| node.name == "Bound")
            .unwrap();
        let variables = &reopened.design_system.as_ref().unwrap().variables;
        let id = |name: &str| {
            variables
                .iter()
                .find(|(_, variable)| variable.name == name)
                .map(|(id, _)| id.clone())
                .unwrap()
        };
        assert_eq!(restored.bindings["fills.0.stops.0.color"], id("Stop Color"));
        assert_eq!(restored.bindings["fills.0.opacity"], id("Fill Opacity"));
        assert_eq!(restored.bindings["effects.0.color"], id("Effect Color"));
        assert_eq!(restored.bindings["effects.0.radius"], id("Effect Radius"));
    }

    #[test]
    fn horizontal_lines_with_square_or_bar_end_markers_export_as_vectors() {
        for (marker, expected) in [
            ("square", crate::stroke::Marker::Square),
            ("bar", crate::stroke::Marker::Bar),
        ] {
            let doc: Document = serde_json::from_value(json!({
                "schemaVersion": 40,
                "id": "issue-4391-line",
                "name": "Line markers",
                "pages": [{"id": "p", "name": "Page", "background": "#ffffff", "children": ["line"]}],
                "nodes": {
                    "line": {
                        "id": "line", "kind": "line", "name": "Line",
                        "width": 120, "height": 0.01,
                        "transform": [1, 0, 0, 1, 12, 20],
                        "strokes": [{
                            "paint": {"kind": "solid", "color": "#000000"},
                            "width": 2, "cap": "butt", "endMarker": marker
                        }]
                    }
                }
            }))
            .unwrap();
            doc.validate().unwrap();
            let bytes = crate::fig::export_fig(&doc).unwrap();
            let files = crate::interop::read_zip_public(&bytes).unwrap();
            let decoded = crate::fig::decode_canvas(&files["canvas.fig"]).unwrap();
            let exported = decoded["nodeChanges"]
                .as_array()
                .unwrap()
                .iter()
                .find(|node| node["name"] == "Line")
                .unwrap();
            assert_eq!(exported["type"], "VECTOR", "{marker}");
            assert!(
                exported["vectorData"]["vectorNetworkBlob"].is_number(),
                "{marker}"
            );
            assert!(
                exported["vectorData"]["styleOverrideTable"]
                    .as_array()
                    .is_some_and(|table| !table.is_empty()),
                "{marker}: {}",
                exported["vectorData"]
            );
            let reopened = crate::fig::import_fig_native(&bytes).unwrap();
            reopened.validate().unwrap();
            let node = reopened
                .nodes
                .values()
                .find(|node| node.name == "Line")
                .unwrap();
            assert_eq!(node.strokes[0].start_marker, crate::stroke::Marker::None);
            assert_eq!(node.strokes[0].end_marker, expected, "{marker}");
            let network = node.network.as_ref().expect("exact line network");
            assert_eq!(network.vertices.len(), 2, "{marker}");
            assert!((network.vertices[0].x).abs() < 1e-6 && (network.vertices[0].y).abs() < 1e-6);
            assert!(
                (network.vertices[1].x - 120.).abs() < 1e-6
                    && (network.vertices[1].y - 0.01).abs() < 1e-6,
                "{marker}: {:?}",
                network.vertices[1]
            );
        }
    }
}
