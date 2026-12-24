//! Wire schema for a saved NODE_CHANGES snapshot.
use super::{EncodePlan, Error, FieldDef, TypeDef, Writer, encode_schema, encode_value};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};

const FIG_KIWI_VERSION: u32 = 106;

// In Kiwi these are numeric enum values, not strings or OpenType tag bytes.
// Array positions are the ordinals in figma-materials-native-2026-10-08.fig.
pub const OPEN_TYPE_FEATURES: [&str; 229] = [
    "PCAP", "C2PC", "CASE", "CPSP", "TITL", "UNIC", "ZERO", "SINF", "ORDN", "AFRC", "DNOM", "NUMR",
    "LIGA", "CLIG", "DLIG", "HLIG", "RLIG", "AALT", "CALT", "RCLT", "SALT", "RVRN", "VERT", "SWSH",
    "CSWH", "NALT", "CCMP", "STCH", "HIST", "SIZE", "ORNM", "ITAL", "RAND", "DTLS", "FLAC", "MGRK",
    "SSTY", "KERN", "FWID", "HWID", "HALT", "TWID", "QWID", "PWID", "JUST", "LFBD", "OPBD", "RTBD",
    "PALT", "PKNA", "LTRA", "LTRM", "RTLA", "RTLM", "ABRV", "ABVM", "ABVS", "VALT", "VHAL", "BLWF",
    "BLWM", "BLWS", "AKHN", "CJCT", "CFAR", "CPCT", "CURS", "DIST", "EXPT", "FALT", "FINA", "FIN2",
    "FIN3", "HALF", "HALN", "HKNA", "HNGL", "HOJO", "INIT", "ISOL", "JP78", "JP83", "JP90", "JP04",
    "LJMO", "LOCL", "MARK", "MEDI", "MED2", "MKMK", "NLCK", "NUKT", "PREF", "PRES", "VPAL", "PSTF",
    "PSTS", "RKRF", "RPHF", "RUBY", "SMPL", "TJMO", "TNAM", "TRAD", "VATU", "VJMO", "VKNA", "VKRN",
    "VRTR", "VRT2", "SS01", "SS02", "SS03", "SS04", "SS05", "SS06", "SS07", "SS08", "SS09", "SS10",
    "SS11", "SS12", "SS13", "SS14", "SS15", "SS16", "SS17", "SS18", "SS19", "SS20", "CV01", "CV02",
    "CV03", "CV04", "CV05", "CV06", "CV07", "CV08", "CV09", "CV10", "CV11", "CV12", "CV13", "CV14",
    "CV15", "CV16", "CV17", "CV18", "CV19", "CV20", "CV21", "CV22", "CV23", "CV24", "CV25", "CV26",
    "CV27", "CV28", "CV29", "CV30", "CV31", "CV32", "CV33", "CV34", "CV35", "CV36", "CV37", "CV38",
    "CV39", "CV40", "CV41", "CV42", "CV43", "CV44", "CV45", "CV46", "CV47", "CV48", "CV49", "CV50",
    "CV51", "CV52", "CV53", "CV54", "CV55", "CV56", "CV57", "CV58", "CV59", "CV60", "CV61", "CV62",
    "CV63", "CV64", "CV65", "CV66", "CV67", "CV68", "CV69", "CV70", "CV71", "CV72", "CV73", "CV74",
    "CV75", "CV76", "CV77", "CV78", "CV79", "CV80", "CV81", "CV82", "CV83", "CV84", "CV85", "CV86",
    "CV87", "CV88", "CV89", "CV90", "CV91", "CV92", "CV93", "CV94", "CV95", "CV96", "CV97", "CV98",
    "CV99",
];

#[derive(Clone, Copy, Default, PartialEq, Eq, Hash)]
struct ExportSchemaFeatures {
    extended_text: bool,
    text_typography: bool,
    text_direction: bool,
    open_type: bool,
    export_bounds: bool,
    internal_pages: bool,
    spatial_3d: bool,
    progressive_blur: bool,
    dynamic_stroke: bool,
    variable_width: bool,
    slots: bool,
    borders_take_space: bool,
    annotations: bool,
    gradient_interpolation: bool,
    stroke_data: bool,
    dash_offset: bool,
    cut_corners: bool,
    handle_mirroring: bool,
    futureox_effect_kind: bool,
    futureox_stroke_cap: bool,
    sketch_semantics: bool,
    frame_overlay: bool,
    target_aspect_ratio: bool,
    draw_features: bool,
    grid_track_flex: bool,
}

fn cached_export_schema(features: ExportSchemaFeatures) -> Arc<(Vec<TypeDef>, Vec<u8>)> {
    static CACHE: LazyLock<Mutex<HashMap<ExportSchemaFeatures, Arc<(Vec<TypeDef>, Vec<u8>)>>>> =
        LazyLock::new(|| Mutex::new(HashMap::new()));
    if let Ok(cache) = CACHE.lock()
        && let Some(entry) = cache.get(&features)
    {
        return entry.clone();
    }
    let types = build_export_schema(features);
    let bytes = encode_schema(&types);
    let deflated = miniz_oxide::deflate::compress_to_vec(&bytes, 6);
    let entry = Arc::new((types, deflated));
    if let Ok(mut cache) = CACHE.lock()
        && cache.len() < 32
    {
        cache.entry(features).or_insert_with(|| entry.clone());
    }
    entry
}

const SKETCH_SEMANTIC_HINTS: [(&str, &str); 5] = [
    ("futureoxCompoundNonzero", "bool"),
    ("futureoxScaleSymbol", "bool"),
    ("futureoxFallbackWeight", "float"),
    ("futureoxAutoLineHeight", "string"),
    ("futureoxCompoundEvenodd", "bool"),
];

fn build_export_schema(features: ExportSchemaFeatures) -> Vec<TypeDef> {
    let ExportSchemaFeatures {
        extended_text,
        text_typography,
        text_direction,
        open_type,
        export_bounds,
        internal_pages,
        spatial_3d,
        progressive_blur,
        dynamic_stroke,
        variable_width,
        slots,
        borders_take_space,
        annotations,
        gradient_interpolation,
        stroke_data,
        dash_offset,
        cut_corners,
        handle_mirroring,
        futureox_effect_kind,
        futureox_stroke_cap,
        sketch_semantics,
        frame_overlay,
        target_aspect_ratio,
        draw_features,
        grid_track_flex,
    } = features;
    let mut raw: Vec<(&str, u8, Vec<(&str, &str, bool)>)> = vec![
        (
            "MessageType",
            0,
            vec![("JOIN_START", "", false), ("NODE_CHANGES", "", false)],
        ),
        (
            "NodePhase",
            0,
            vec![("CREATED", "", false), ("REMOVED", "", false)],
        ),
        (
            "NodeType",
            0,
            vec![
                ("NONE", "", false),
                ("DOCUMENT", "", false),
                ("CANVAS", "", false),
                ("GROUP", "", false),
                ("FRAME", "", false),
                ("BOOLEAN_OPERATION", "", false),
                ("VECTOR", "", false),
                ("STAR", "", false),
                ("LINE", "", false),
                ("ELLIPSE", "", false),
                ("RECTANGLE", "", false),
                ("REGULAR_POLYGON", "", false),
                ("ROUNDED_RECTANGLE", "", false),
                ("TEXT", "", false),
                ("SLICE", "", false),
                ("SYMBOL", "", false),
                ("INSTANCE", "", false),
                ("STICKY", "", false),
                ("SHAPE_WITH_TEXT", "", false),
                ("CONNECTOR", "", false),
                ("CODE_BLOCK", "", false),
                ("WIDGET", "", false),
                ("STAMP", "", false),
                ("MEDIA", "", false),
                ("HIGHLIGHT", "", false),
                ("SECTION", "", false),
                ("SECTION_OVERLAY", "", false),
                ("WASHI_TAPE", "", false),
                ("VARIABLE", "", false),
                ("TABLE", "", false),
                ("TABLE_CELL", "", false),
                ("VARIABLE_SET", "", false),
            ],
        ),
        (
            "BlendMode",
            0,
            vec![
                ("PASS_THROUGH", "", false),
                ("NORMAL", "", false),
                ("DARKEN", "", false),
                ("MULTIPLY", "", false),
                ("LINEAR_BURN", "", false),
                ("COLOR_BURN", "", false),
                ("LIGHTEN", "", false),
                ("SCREEN", "", false),
                ("LINEAR_DODGE", "", false),
                ("COLOR_DODGE", "", false),
                ("OVERLAY", "", false),
                ("SOFT_LIGHT", "", false),
                ("HARD_LIGHT", "", false),
                ("DIFFERENCE", "", false),
                ("EXCLUSION", "", false),
                ("HUE", "", false),
                ("SATURATION", "", false),
                ("COLOR", "", false),
                ("LUMINOSITY", "", false),
                ("UNSET", "", false),
                ("PLUS_DARKER", "", false),
                ("PLUS_LIGHTER", "", false),
            ],
        ),
        (
            "PaintType",
            0,
            vec![
                ("SOLID", "", false),
                ("GRADIENT_LINEAR", "", false),
                ("GRADIENT_RADIAL", "", false),
                ("GRADIENT_ANGULAR", "", false),
                ("GRADIENT_DIAMOND", "", false),
                ("IMAGE", "", false),
                ("VIDEO", "", false),
                ("EMOJI", "", false),
                ("PATTERN", "", false),
            ],
        ),
        (
            "ImageScaleMode",
            0,
            vec![
                ("STRETCH", "", false),
                ("FIT", "", false),
                ("FILL", "", false),
                ("TILE", "", false),
            ],
        ),
        (
            "PatternTileType",
            0,
            vec![
                ("RECTANGULAR", "", false),
                ("HORIZONTAL_HEXAGONAL", "", false),
                ("VERTICAL_HEXAGONAL", "", false),
            ],
        ),
        (
            "PatternAlignment",
            0,
            vec![
                ("START", "", false),
                ("CENTER", "", false),
                ("END", "", false),
            ],
        ),
        (
            "EffectType",
            0,
            vec![
                ("INNER_SHADOW", "", false),
                ("DROP_SHADOW", "", false),
                ("FOREGROUND_BLUR", "", false),
                ("BACKGROUND_BLUR", "", false),
                ("GRAIN", "", false),
                ("NOISE", "", false),
                ("GLASS", "", false),
            ],
        ),
        (
            "NoiseType",
            0,
            vec![
                ("MULTITONE", "", false),
                ("MONOTONE", "", false),
                ("DUOTONE", "", false),
            ],
        ),
        (
            "WindingRule",
            0,
            vec![("NONZERO", "", false), ("ODD", "", false)],
        ),
        (
            "MaskType",
            0,
            vec![
                ("ALPHA", "", false),
                ("OUTLINE", "", false),
                ("LUMINANCE", "", false),
            ],
        ),
        (
            "StrokeAlign",
            0,
            vec![
                ("CENTER", "", false),
                ("INSIDE", "", false),
                ("OUTSIDE", "", false),
            ],
        ),
        (
            "StrokeCap",
            0,
            vec![
                ("NONE", "", false),
                ("ROUND", "", false),
                ("SQUARE", "", false),
                ("ARROW_LINES", "", false),
                ("ARROW_EQUILATERAL", "", false),
                ("DIAMOND_FILLED", "", false),
                ("TRIANGLE_FILLED", "", false),
                ("HIGHLIGHT", "", false),
                ("WASHI_TAPE_1", "", false),
                ("WASHI_TAPE_2", "", false),
                ("WASHI_TAPE_3", "", false),
                ("WASHI_TAPE_4", "", false),
                ("WASHI_TAPE_5", "", false),
                ("WASHI_TAPE_6", "", false),
                ("CIRCLE_FILLED", "", false),
                ("ERD_ZERO_OR_ONE", "", false),
                ("ERD_EXACTLY_ONE", "", false),
                ("ERD_ZERO_OR_MORE", "", false),
                ("ERD_ONE_OR_MORE", "", false),
                ("ERD_ONE", "", false),
                ("ERD_MANY", "", false),
                ("SQUARE_FILLED", "", false),
                ("BAR", "", false),
            ],
        ),
        (
            "StrokeJoin",
            0,
            vec![
                ("MITER", "", false),
                ("BEVEL", "", false),
                ("ROUND", "", false),
            ],
        ),
        (
            "BooleanOperation",
            0,
            vec![
                ("UNION", "", false),
                ("INTERSECT", "", false),
                ("SUBTRACT", "", false),
                ("XOR", "", false),
            ],
        ),
        (
            "ConstraintType",
            0,
            vec![
                ("MIN", "", false),
                ("CENTER", "", false),
                ("MAX", "", false),
                ("STRETCH", "", false),
                ("SCALE", "", false),
            ],
        ),
        (
            "StackMode",
            0,
            vec![
                ("NONE", "", false),
                ("HORIZONTAL", "", false),
                ("VERTICAL", "", false),
                ("GRID", "", false),
            ],
        ),
        (
            "StackSize",
            0,
            vec![
                ("FIXED", "", false),
                ("RESIZE_TO_FIT", "", false),
                ("RESIZE_TO_FIT_WITH_IMPLICIT_SIZE", "", false),
            ],
        ),
        (
            "StackJustify",
            0,
            vec![
                ("MIN", "", false),
                ("CENTER", "", false),
                ("MAX", "", false),
                ("SPACE_EVENLY", "", false),
                ("SPACE_BETWEEN", "", false),
                ("SPACE_AROUND", "", false),
            ],
        ),
        (
            "StackAlign",
            0,
            vec![
                ("MIN", "", false),
                ("CENTER", "", false),
                ("MAX", "", false),
                ("BASELINE", "", false),
            ],
        ),
        (
            "StackCounterAlign",
            0,
            vec![
                ("MIN", "", false),
                ("CENTER", "", false),
                ("MAX", "", false),
                ("STRETCH", "", false),
                ("AUTO", "", false),
            ],
        ),
        (
            "StackCounterAlignContent",
            0,
            vec![("AUTO", "", false), ("SPACE_BETWEEN", "", false)],
        ),
        (
            "StackWrap",
            0,
            vec![("NO_WRAP", "", false), ("WRAP", "", false)],
        ),
        (
            "StackPositioning",
            0,
            vec![("AUTO", "", false), ("ABSOLUTE", "", false)],
        ),
        (
            "GridTrackSizingType",
            0,
            vec![
                ("FLEX", "", false),
                ("FIXED", "", false),
                ("HUG", "", false),
            ],
        ),
        (
            "GridChildAlign",
            0,
            vec![
                ("AUTO", "", false),
                ("MIN", "", false),
                ("CENTER", "", false),
                ("MAX", "", false),
                ("STRETCH", "", false),
            ],
        ),
        (
            "TextAlignHorizontal",
            0,
            vec![
                ("LEFT", "", false),
                ("CENTER", "", false),
                ("RIGHT", "", false),
                ("JUSTIFIED", "", false),
            ],
        ),
        (
            "TextAlignVertical",
            0,
            vec![
                ("TOP", "", false),
                ("CENTER", "", false),
                ("BOTTOM", "", false),
            ],
        ),
        (
            "TextAutoResize",
            0,
            vec![
                ("NONE", "", false),
                ("WIDTH_AND_HEIGHT", "", false),
                ("HEIGHT", "", false),
            ],
        ),
        (
            "TextCase",
            0,
            vec![
                ("ORIGINAL", "", false),
                ("UPPER", "", false),
                ("LOWER", "", false),
                ("TITLE", "", false),
                ("SMALL_CAPS", "", false),
                ("SMALL_CAPS_FORCED", "", false),
            ],
        ),
        (
            "TextDecoration",
            0,
            vec![
                ("NONE", "", false),
                ("UNDERLINE", "", false),
                ("STRIKETHROUGH", "", false),
            ],
        ),
        (
            "TextTruncation",
            0,
            vec![("DISABLED", "", false), ("ENDING", "", false)],
        ),
        (
            "NumberUnits",
            0,
            vec![
                ("RAW", "", false),
                ("PIXELS", "", false),
                ("PERCENT", "", false),
            ],
        ),
        (
            "LineType",
            0,
            vec![
                ("PLAIN", "", false),
                ("ORDERED_LIST", "", false),
                ("UNORDERED_LIST", "", false),
            ],
        ),
        ("Axis", 0, vec![("X", "", false), ("Y", "", false)]),
        (
            "LayoutGridType",
            0,
            vec![
                ("MIN", "", false),
                ("CENTER", "", false),
                ("STRETCH", "", false),
                ("MAX", "", false),
            ],
        ),
        (
            "LayoutGridPattern",
            0,
            vec![("STRIPES", "", false), ("GRID", "", false)],
        ),
        (
            "ImageType",
            0,
            vec![
                ("PNG", "", false),
                ("JPG", "", false),
                ("SVG", "", false),
                ("PDF", "", false),
            ],
        ),
        (
            "ExportConstraintType",
            0,
            vec![
                ("CONTENT_SCALE", "", false),
                ("CONTENT_WIDTH", "", false),
                ("CONTENT_HEIGHT", "", false),
            ],
        ),
        (
            "ScrollDirection",
            0,
            vec![
                ("NONE", "", false),
                ("HORIZONTAL", "", false),
                ("VERTICAL", "", false),
                ("BOTH", "", false),
            ],
        ),
        (
            "ScrollBehavior",
            0,
            vec![
                ("SCROLLS", "", false),
                ("FIXED_WHEN_CHILD_OF_SCROLLING_FRAME", "", false),
                ("STICKY_SCROLLS", "", false),
            ],
        ),
        (
            "ComponentPropType",
            0,
            vec![
                ("BOOL", "", false),
                ("TEXT", "", false),
                ("COLOR", "", false),
                ("INSTANCE_SWAP", "", false),
                ("VARIANT", "", false),
            ],
        ),
        (
            "ComponentPropNodeField",
            0,
            vec![
                ("VISIBLE", "", false),
                ("TEXT_DATA", "", false),
                ("OVERRIDDEN_SYMBOL_ID", "", false),
            ],
        ),
        (
            "VariableDataType",
            0,
            vec![
                ("BOOLEAN", "", false),
                ("FLOAT", "", false),
                ("STRING", "", false),
                ("ALIAS", "", false),
                ("COLOR", "", false),
                ("EXPRESSION", "", false),
                ("EASING", "", false),
                ("TIMING", "", false),
                ("MAP", "", false),
            ],
        ),
        (
            "VariableResolvedDataType",
            0,
            vec![
                ("BOOLEAN", "", false),
                ("FLOAT", "", false),
                ("STRING", "", false),
                ("COLOR", "", false),
                ("EASING", "", false),
                ("TIMING", "", false),
                ("MAP", "", false),
            ],
        ),
        (
            "VariableField",
            0,
            vec![
                ("MISSING", "", false),
                ("CORNER_RADIUS", "", false),
                ("PARAGRAPH_SPACING", "", false),
                ("PARAGRAPH_INDENT", "", false),
                ("STROKE_WEIGHT", "", false),
                ("STACK_SPACING", "", false),
                ("STACK_PADDING_LEFT", "", false),
                ("STACK_PADDING_TOP", "", false),
                ("STACK_PADDING_RIGHT", "", false),
                ("STACK_PADDING_BOTTOM", "", false),
                ("VISIBLE", "", false),
                ("TEXT_DATA", "", false),
                ("WIDTH", "", false),
                ("HEIGHT", "", false),
                ("RECTANGLE_TOP_LEFT_CORNER_RADIUS", "", false),
                ("RECTANGLE_TOP_RIGHT_CORNER_RADIUS", "", false),
                ("RECTANGLE_BOTTOM_LEFT_CORNER_RADIUS", "", false),
                ("RECTANGLE_BOTTOM_RIGHT_CORNER_RADIUS", "", false),
                ("BORDER_TOP_WEIGHT", "", false),
                ("BORDER_BOTTOM_WEIGHT", "", false),
                ("BORDER_LEFT_WEIGHT", "", false),
                ("BORDER_RIGHT_WEIGHT", "", false),
                ("VARIANT_PROPERTIES", "", false),
                ("STACK_COUNTER_SPACING", "", false),
                ("MIN_WIDTH", "", false),
                ("MAX_WIDTH", "", false),
                ("MIN_HEIGHT", "", false),
                ("MAX_HEIGHT", "", false),
                ("FONT_FAMILY", "", false),
                ("FONT_STYLE", "", false),
                ("FONT_VARIATIONS", "", false),
                ("OPACITY", "", false),
                ("FONT_SIZE", "", false),
                ("LETTER_SPACING", "", false),
                ("LINE_HEIGHT", "", false),
                ("FONT_WEIGHT", "", false),
                ("GRID_COLUMN_GAP", "", false),
                ("GRID_ROW_GAP", "", false),
            ],
        ),
        (
            "InteractionType",
            0,
            vec![
                ("ON_CLICK", "", false),
                ("AFTER_TIMEOUT", "", false),
                ("MOUSE_IN", "", false),
                ("MOUSE_OUT", "", false),
                ("ON_HOVER", "", false),
                ("MOUSE_DOWN", "", false),
                ("MOUSE_UP", "", false),
                ("ON_PRESS", "", false),
                ("NONE", "", false),
                ("DRAG", "", false),
                ("ON_KEY_DOWN", "", false),
                ("ON_VOICE", "", false),
                ("ON_MEDIA_HIT", "", false),
                ("ON_MEDIA_END", "", false),
                ("MOUSE_ENTER", "", false),
                ("MOUSE_LEAVE", "", false),
            ],
        ),
        (
            "ConnectionType",
            0,
            vec![
                ("NONE", "", false),
                ("INTERNAL_NODE", "", false),
                ("URL", "", false),
                ("BACK", "", false),
                ("CLOSE", "", false),
                ("SET_VARIABLE", "", false),
                ("UPDATE_MEDIA_RUNTIME", "", false),
                ("CONDITIONAL", "", false),
                ("SET_VARIABLE_MODE", "", false),
                ("OBJECT_ANIMATION", "", false),
                ("UPDATE_ANIMATION_TIMELINE_STATE", "", false),
            ],
        ),
        (
            "NavigationType",
            0,
            vec![
                ("NAVIGATE", "", false),
                ("OVERLAY", "", false),
                ("SWAP", "", false),
                ("SWAP_STATE", "", false),
                ("SCROLL_TO", "", false),
            ],
        ),
        (
            "TransitionType",
            0,
            vec![
                ("INSTANT_TRANSITION", "", false),
                ("DISSOLVE", "", false),
                ("FADE", "", false),
                ("SLIDE_FROM_LEFT", "", false),
                ("SLIDE_FROM_RIGHT", "", false),
                ("SLIDE_FROM_TOP", "", false),
                ("SLIDE_FROM_BOTTOM", "", false),
                ("PUSH_FROM_LEFT", "", false),
                ("PUSH_FROM_RIGHT", "", false),
                ("PUSH_FROM_TOP", "", false),
                ("PUSH_FROM_BOTTOM", "", false),
                ("MOVE_FROM_LEFT", "", false),
                ("MOVE_FROM_RIGHT", "", false),
                ("MOVE_FROM_TOP", "", false),
                ("MOVE_FROM_BOTTOM", "", false),
                ("SLIDE_OUT_TO_LEFT", "", false),
                ("SLIDE_OUT_TO_RIGHT", "", false),
                ("SLIDE_OUT_TO_TOP", "", false),
                ("SLIDE_OUT_TO_BOTTOM", "", false),
                ("MOVE_OUT_TO_LEFT", "", false),
                ("MOVE_OUT_TO_RIGHT", "", false),
                ("MOVE_OUT_TO_TOP", "", false),
                ("MOVE_OUT_TO_BOTTOM", "", false),
                ("MAGIC_MOVE", "", false),
                ("SMART_ANIMATE", "", false),
                ("SCROLL_ANIMATE", "", false),
            ],
        ),
        (
            "EasingType",
            0,
            vec![
                ("IN_CUBIC", "", false),
                ("OUT_CUBIC", "", false),
                ("INOUT_CUBIC", "", false),
                ("LINEAR", "", false),
                ("IN_BACK_CUBIC", "", false),
                ("OUT_BACK_CUBIC", "", false),
                ("INOUT_BACK_CUBIC", "", false),
                ("CUSTOM_CUBIC", "", false),
                ("SPRING", "", false),
                ("GENTLE_SPRING", "", false),
                ("CUSTOM_SPRING", "", false),
                ("SPRING_PRESET_ONE", "", false),
                ("SPRING_PRESET_TWO", "", false),
                ("SPRING_PRESET_THREE", "", false),
                ("HOLD", "", false),
                ("EASE_IN", "", false),
            ],
        ),
        (
            "MediaAction",
            0,
            vec![
                ("PLAY", "", false),
                ("PAUSE", "", false),
                ("TOGGLE_PLAY_PAUSE", "", false),
                ("MUTE", "", false),
                ("UNMUTE", "", false),
                ("TOGGLE_MUTE_UNMUTE", "", false),
                ("SKIP_FORWARD", "", false),
                ("SKIP_BACKWARD", "", false),
                ("SKIP_TO", "", false),
                ("SET_PLAYBACK_RATE", "", false),
                ("STOP", "", false),
            ],
        ),
        // Structs (kind = 1)
        (
            "GUID",
            1,
            vec![("sessionID", "uint", false), ("localID", "uint", false)],
        ),
        (
            "ParentIndex",
            1,
            vec![("guid", "GUID", false), ("position", "string", false)],
        ),
        (
            "Vector",
            1,
            vec![("x", "float", false), ("y", "float", false)],
        ),
        (
            "Color",
            1,
            vec![
                ("r", "float", false),
                ("g", "float", false),
                ("b", "float", false),
                ("a", "float", false),
            ],
        ),
        (
            "ColorStop",
            1,
            vec![("color", "Color", false), ("position", "float", false)],
        ),
        (
            "Matrix",
            1,
            vec![
                ("m00", "float", false),
                ("m01", "float", false),
                ("m02", "float", false),
                ("m10", "float", false),
                ("m11", "float", false),
                ("m12", "float", false),
            ],
        ),
        (
            "Number",
            1,
            vec![("value", "float", false), ("units", "NumberUnits", false)],
        ),
        (
            "FontName",
            1,
            vec![
                ("family", "string", false),
                ("style", "string", false),
                ("postscript", "string", false),
            ],
        ),
        (
            "DocumentColorProfile",
            0,
            vec![
                ("LEGACY", "", false),
                ("SRGB", "", false),
                ("DISPLAY_P3", "", false),
            ],
        ),
        ("Blob", 1, vec![("bytes", "byte", true)]),
        // Messages (kind = 2)
        ("OptionalVector", 2, vec![("value", "Vector", false)]),
        (
            "Image",
            2,
            vec![
                ("hash", "byte", true),
                ("name", "string", false),
                ("dataBlob", "uint", false),
            ],
        ),
        (
            "PaintFilterMessage",
            2,
            vec![
                ("tint", "float", false),
                ("shadows", "float", false),
                ("highlights", "float", false),
                ("detail", "float", false),
                ("exposure", "float", false),
                ("vignette", "float", false),
                ("temperature", "float", false),
                ("vibrance", "float", false),
                ("contrast", "float", false),
                ("brightness", "float", false),
            ],
        ),
        (
            "AssetRef",
            2,
            vec![("key", "string", false), ("version", "string", false)],
        ),
        (
            "StyleId",
            2,
            vec![("guid", "GUID", false), ("assetRef", "AssetRef", false)],
        ),
        (
            "VariableID",
            2,
            vec![("guid", "GUID", false), ("assetRef", "AssetRef", false)],
        ),
        (
            "VariableSetID",
            2,
            vec![("guid", "GUID", false), ("assetRef", "AssetRef", false)],
        ),
        (
            "ExpressionFunction",
            0,
            vec![
                ("ADDITION", "", false),
                ("SUBTRACTION", "", false),
                ("RESOLVE_VARIANT", "", false),
                ("MULTIPLY", "", false),
                ("DIVIDE", "", false),
                ("EQUALS", "", false),
                ("NOT_EQUAL", "", false),
                ("LESS_THAN", "", false),
                ("LESS_THAN_OR_EQUAL", "", false),
                ("GREATER_THAN", "", false),
                ("GREATER_THAN_OR_EQUAL", "", false),
                ("AND", "", false),
                ("OR", "", false),
                ("NOT", "", false),
                ("STRINGIFY", "", false),
                ("TERNARY", "", false),
                ("VAR_MODE_LOOKUP", "", false),
                ("NEGATE", "", false),
            ],
        ),
        (
            "Expression",
            2,
            vec![
                ("expressionFunction", "ExpressionFunction", false),
                ("expressionArguments", "VariableData", true),
            ],
        ),
        (
            "ConditionalActions",
            2,
            vec![
                ("actions", "PrototypeAction", true),
                ("condition", "VariableData", false),
            ],
        ),
        (
            "BezierHandles",
            2,
            vec![
                ("p1x", "float", false),
                ("p1y", "float", false),
                ("p2x", "float", false),
                ("p2y", "float", false),
            ],
        ),
        (
            "SpringType",
            0,
            vec![("NORMALIZED", "", false), ("PHYSICAL", "", false)],
        ),
        (
            "SpringParams",
            2,
            vec![
                ("stiffness", "float", false),
                ("damping", "float", false),
                ("mass", "float", false),
                ("springType", "SpringType", false),
            ],
        ),
        (
            "TransitionEasingAnyValue",
            2,
            vec![
                ("springEasing", "SpringParams", false),
                ("bezierEasing", "BezierHandles", false),
            ],
        ),
        (
            "EasingData",
            2,
            vec![
                ("easingType", "EasingType", false),
                ("easingValue", "TransitionEasingAnyValue", false),
            ],
        ),
        (
            "VariableAnyValue",
            2,
            vec![
                ("boolValue", "bool", false),
                ("textValue", "string", false),
                ("floatValue", "float", false),
                ("alias", "VariableID", false),
                ("colorValue", "Color", false),
                ("expressionValue", "Expression", false),
                ("mapValue", "VariableMap", false),
                ("easingValue", "EasingData", false),
            ],
        ),
        (
            "VariableData",
            2,
            vec![
                ("value", "VariableAnyValue", false),
                ("dataType", "VariableDataType", false),
                ("resolvedDataType", "VariableResolvedDataType", false),
            ],
        ),
        (
            "VariableMapValue",
            2,
            vec![("key", "string", false), ("value", "VariableData", false)],
        ),
        ("VariableMap", 2, vec![("values", "VariableMapValue", true)]),
        (
            "VariableSetMode",
            2,
            vec![
                ("id", "GUID", false),
                ("name", "string", false),
                ("sortPosition", "string", false),
            ],
        ),
        (
            "VariableDataValuesEntry",
            2,
            vec![
                ("modeID", "GUID", false),
                ("variableData", "VariableData", false),
            ],
        ),
        (
            "VariableDataValues",
            2,
            vec![("entries", "VariableDataValuesEntry", true)],
        ),
        (
            "VariableDataMapEntry",
            2,
            vec![
                ("nodeField", "uint", false),
                ("variableData", "VariableData", false),
                ("variableField", "VariableField", false),
            ],
        ),
        (
            "VariableDataMap",
            2,
            vec![("entries", "VariableDataMapEntry", true)],
        ),
        (
            "VariableModeBySetMapEntry",
            2,
            vec![
                ("variableSetID", "VariableSetID", false),
                ("variableModeID", "GUID", false),
            ],
        ),
        (
            "VariableModeBySetMap",
            2,
            vec![("entries", "VariableModeBySetMapEntry", true)],
        ),
        (
            "ColorStopVar",
            2,
            vec![
                ("color", "Color", false),
                ("position", "float", false),
                ("colorVar", "VariableData", false),
            ],
        ),
        (
            "Paint",
            2,
            vec![
                ("type", "PaintType", false),
                ("color", "Color", false),
                ("opacity", "float", false),
                ("visible", "bool", false),
                ("blendMode", "BlendMode", false),
                ("stops", "ColorStop", true),
                ("transform", "Matrix", false),
                ("image", "Image", false),
                ("imageScaleMode", "ImageScaleMode", false),
                ("scale", "float", false),
                ("paintFilter", "PaintFilterMessage", false),
                ("colorVar", "VariableData", false),
                ("stopsVar", "ColorStopVar", true),
                ("sourceNodeId", "GUID", false),
                ("rotation", "float", false),
                ("patternSpacing", "Vector", false),
                ("patternTileType", "PatternTileType", false),
                ("horizontalAlignment", "PatternAlignment", false),
                ("verticalAlignment", "PatternAlignment", false),
                ("opacityVar", "VariableData", false),
            ],
        ),
        (
            "Effect",
            2,
            vec![
                ("type", "EffectType", false),
                ("offset", "Vector", false),
                ("radius", "float", false),
                ("visible", "bool", false),
                ("blendMode", "BlendMode", false),
                ("spread", "float", false),
                ("showShadowBehindNode", "bool", false),
                ("color", "Color", false),
                ("secondaryColor", "Color", false),
                ("noiseSize", "Vector", false),
                ("clipToShape", "bool", false),
                ("density", "float", false),
                ("noiseType", "NoiseType", false),
                ("opacity", "float", false),
                ("refractionRadius", "float", false),
                ("specularAngle", "float", false),
                ("specularIntensity", "float", false),
                ("bevelSize", "float", false),
                ("chromaticAberration", "float", false),
                ("refractionIntensity", "float", false),
                ("reflectionDistance", "float", false),
                ("seed", "uint", false),
                ("colorVar", "VariableData", false),
                ("radiusVar", "VariableData", false),
                ("spreadVar", "VariableData", false),
                ("xVar", "VariableData", false),
                ("yVar", "VariableData", false),
            ],
        ),
        (
            "ArcData",
            2,
            vec![
                ("startingAngle", "float", false),
                ("endingAngle", "float", false),
                ("innerRadius", "float", false),
            ],
        ),
        (
            "Path",
            2,
            vec![
                ("windingRule", "WindingRule", false),
                ("commandsBlob", "uint", false),
                ("styleID", "uint", false),
            ],
        ),
        (
            "VectorData",
            2,
            vec![
                ("vectorNetworkBlob", "uint", false),
                ("normalizedSize", "Vector", false),
                ("styleOverrideTable", "NodeChange", true),
            ],
        ),
        (
            "Hyperlink",
            2,
            vec![("url", "string", false), ("openInNewTab", "bool", false)],
        ),
        (
            "TextLineData",
            2,
            vec![
                ("lineType", "LineType", false),
                ("indentationLevel", "int", false),
                ("isFirstLineOfList", "bool", false),
                ("listStartOffset", "int", false),
                ("isLineChecked", "bool", false),
            ],
        ),
        (
            "TextData",
            2,
            vec![
                ("characters", "string", false),
                ("characterStyleIDs", "uint", true),
                ("styleOverrideTable", "NodeChange", true),
                ("lines", "TextLineData", true),
            ],
        ),
        (
            "LayoutGrid",
            2,
            vec![
                ("type", "LayoutGridType", false),
                ("axis", "Axis", false),
                ("visible", "bool", false),
                ("numSections", "int", false),
                ("offset", "float", false),
                ("sectionSize", "float", false),
                ("gutterSize", "float", false),
                ("color", "Color", false),
                ("pattern", "LayoutGridPattern", false),
            ],
        ),
        (
            "ExportConstraint",
            2,
            vec![
                ("type", "ExportConstraintType", false),
                ("value", "float", false),
            ],
        ),
        (
            "ExportSettings",
            2,
            vec![
                ("suffix", "string", false),
                ("imageType", "ImageType", false),
                ("constraint", "ExportConstraint", false),
            ],
        ),
        (
            "Guide",
            2,
            vec![
                ("axis", "Axis", false),
                ("offset", "float", false),
                ("guid", "GUID", false),
            ],
        ),
        (
            "GUIDPositionMapEntry",
            2,
            vec![("id", "GUID", false), ("position", "string", false)],
        ),
        (
            "GUIDPositionMap",
            2,
            vec![("entries", "GUIDPositionMapEntry", true)],
        ),
        (
            "GridTrackSizingFunction",
            2,
            vec![
                ("type", "GridTrackSizingType", false),
                ("value", "float", false),
            ],
        ),
        (
            "GridTrackSize",
            2,
            vec![
                ("minSizing", "GridTrackSizingFunction", false),
                ("maxSizing", "GridTrackSizingFunction", false),
            ],
        ),
        (
            "GUIDGridTrackSizeMapEntry",
            2,
            vec![("id", "GUID", false), ("trackSize", "GridTrackSize", false)],
        ),
        (
            "GUIDGridTrackSizeMap",
            2,
            vec![("entries", "GUIDGridTrackSizeMapEntry", true)],
        ),
        ("GUIDPath", 2, vec![("guids", "GUID", true)]),
        (
            "SymbolData",
            2,
            vec![
                ("symbolID", "GUID", false),
                ("symbolOverrides", "NodeChange", true),
            ],
        ),
        (
            "ComponentPropValue",
            2,
            vec![
                ("boolValue", "bool", false),
                ("textValue", "TextData", false),
                ("guidValue", "GUID", false),
            ],
        ),
        (
            "ComponentPropDef",
            2,
            vec![
                ("id", "GUID", false),
                ("name", "string", false),
                ("initialValue", "ComponentPropValue", false),
                ("type", "ComponentPropType", false),
            ],
        ),
        (
            "ComponentPropAssignment",
            2,
            vec![
                ("defID", "GUID", false),
                ("value", "ComponentPropValue", false),
                // Native FIG ComponentPropAssignment field 3, verified from
                // figma-materials-native-2026-10-08.fig and public fixtures.
                ("varValue", "VariableData", false),
            ],
        ),
        (
            "ComponentPropRef",
            2,
            vec![
                ("defID", "GUID", false),
                ("componentPropNodeField", "ComponentPropNodeField", false),
            ],
        ),
        (
            "FlowStartingPoint",
            2,
            vec![("nodeID", "GUID", false), ("name", "string", false)],
        ),
        (
            "PrototypeStartingPoint",
            2,
            vec![
                ("name", "string", false),
                ("description", "string", false),
                ("position", "string", false),
            ],
        ),
        (
            "PrototypeDeviceType",
            0,
            vec![
                ("NONE", "", false),
                ("PRESET", "", false),
                ("CUSTOM", "", false),
                ("PRESENTATION", "", false),
            ],
        ),
        (
            "DeviceRotation",
            0,
            vec![("NONE", "", false), ("CCW_90", "", false)],
        ),
        (
            "PrototypeDevice",
            2,
            vec![
                ("type", "PrototypeDeviceType", false),
                ("size", "Vector", false),
                ("presetIdentifier", "string", false),
                ("rotation", "DeviceRotation", false),
            ],
        ),
        (
            "TriggerDevice",
            0,
            vec![
                ("KEYBOARD", "", false),
                ("UNKNOWN_CONTROLLER", "", false),
                ("XBOX_ONE", "", false),
                ("PS4", "", false),
                ("SWITCH_PRO", "", false),
                ("GAMEPAD", "", false),
            ],
        ),
        (
            "KeyTrigger",
            2,
            vec![
                ("keyCodes", "int", true),
                ("triggerDevice", "TriggerDevice", false),
            ],
        ),
        (
            "PrototypeEvent",
            2,
            vec![
                ("interactionType", "InteractionType", false),
                ("interactionMaintained", "bool", false),
                ("interactionDuration", "float", false),
                ("keyTrigger", "KeyTrigger", false),
                ("voiceEventPhrase", "string", false),
                ("transitionTimeout", "float", false),
                ("mediaHitTime", "float", false),
                ("transitionTimeoutVar", "VariableData", false),
            ],
        ),
        ("PrototypeVariableTarget", 2, vec![("id", "VariableID", false)]),
        ("PrototypeAction", 2, vec![
                ("transitionNodeID", "GUID", false),
                ("transitionType", "TransitionType", false),
                ("transitionDuration", "float", false),
                ("easingType", "EasingType", false),
                ("easingFunction", "float", true),
                ("extraScrollOffset", "Vector", false),
                ("connectionType", "ConnectionType", false),
                ("connectionURL", "string", false),
                ("overlayRelativePosition", "Vector", false),
                ("navigationType", "NavigationType", false),
                ("transitionPreserveScroll", "bool", false),
                ("targetVariableID", "GUID", false),
                ("targetVariable", "PrototypeVariableTarget", false),
                ("mediaAction", "MediaAction", false),
                ("transitionResetVideoPosition", "bool", false),
                ("openUrlInNewTab", "bool", false),
                ("targetVariableData", "VariableData", false),
                ("mediaSkipToTime", "float", false),
                ("mediaSkipByAmount", "float", false),
                ("conditionalActions", "ConditionalActions", true),
                ("transitionResetScrollPosition", "bool", false),
                ("transitionResetInteractiveComponents", "bool", false),
                ("targetVariableSetID", "VariableSetID", false),
                ("targetVariableModeID", "GUID", false),
                ("transitionShouldSmartAnimate", "bool", false),
            ],
        ),
        (
            "PrototypeInteraction",
            2,
            vec![
                ("id", "GUID", false),
                ("event", "PrototypeEvent", false),
                ("actions", "PrototypeAction", true),
                ("isDeleted", "bool", false),
            ],
        ),
        (
            "NodeChange",
            2,
            vec![
                ("guid", "GUID", false),
                ("phase", "NodePhase", false),
                ("parentIndex", "ParentIndex", false),
                ("type", "NodeType", false),
                ("name", "string", false),
                ("visible", "bool", false),
                ("locked", "bool", false),
                ("opacity", "float", false),
                ("blendMode", "BlendMode", false),
                ("size", "Vector", false),
                ("transform", "Matrix", false),
                ("proportionsConstrained", "bool", false),
                ("frameMaskDisabled", "bool", false),
                ("isStateGroup", "bool", false),
                ("mask", "bool", false),
                ("maskType", "MaskType", false),
                ("backgroundColor", "Color", false),
                ("fillPaints", "Paint", true),
                ("strokePaints", "Paint", true),
                ("strokeWeight", "float", false),
                ("strokeAlign", "StrokeAlign", false),
                ("strokeCap", "StrokeCap", false),
                ("strokeJoin", "StrokeJoin", false),
                ("miterLimit", "float", false),
                ("dashPattern", "float", true),
                ("borderStrokeWeightsIndependent", "bool", false),
                ("borderTopWeight", "float", false),
                ("borderRightWeight", "float", false),
                ("borderBottomWeight", "float", false),
                ("borderLeftWeight", "float", false),
                ("cornerRadius", "float", false),
                ("cornerSmoothing", "float", false),
                ("rectangleCornerRadiiIndependent", "bool", false),
                ("rectangleTopLeftCornerRadius", "float", false),
                ("rectangleTopRightCornerRadius", "float", false),
                ("rectangleBottomRightCornerRadius", "float", false),
                ("rectangleBottomLeftCornerRadius", "float", false),
                ("count", "uint", false),
                ("starInnerScale", "float", false),
                ("arcData", "ArcData", false),
                ("booleanOperation", "BooleanOperation", false),
                ("vectorData", "VectorData", false),
                ("fillGeometry", "Path", true),
                ("effects", "Effect", true),
                ("layoutGrids", "LayoutGrid", true),
                ("exportSettings", "ExportSettings", true),
                ("guides", "Guide", true),
                ("fontName", "FontName", false),
                ("fontSize", "float", false),
                ("textAlignHorizontal", "TextAlignHorizontal", false),
                ("textAlignVertical", "TextAlignVertical", false),
                ("textAutoResize", "TextAutoResize", false),
                ("lineHeight", "Number", false),
                ("letterSpacing", "Number", false),
                ("paragraphSpacing", "float", false),
                ("paragraphIndent", "float", false),
                ("textCase", "TextCase", false),
                ("textDecoration", "TextDecoration", false),
                ("maxLines", "int", false),
                ("textTruncation", "TextTruncation", false),
                ("hyperlink", "Hyperlink", false),
                ("textData", "TextData", false),
                ("styleID", "uint", false),
                ("stackMode", "StackMode", false),
                ("stackSpacing", "float", false),
                ("stackCounterSpacing", "float", false),
                ("stackHorizontalPadding", "float", false),
                ("stackVerticalPadding", "float", false),
                ("stackPaddingRight", "float", false),
                ("stackPaddingBottom", "float", false),
                ("stackWrap", "StackWrap", false),
                ("stackPrimaryAlignItems", "StackJustify", false),
                ("stackCounterAlignItems", "StackAlign", false),
                (
                    "stackCounterAlignContent",
                    "StackCounterAlignContent",
                    false,
                ),
                ("stackPrimarySizing", "StackSize", false),
                ("stackCounterSizing", "StackSize", false),
                ("stackReverseZIndex", "bool", false),
                ("stackPositioning", "StackPositioning", false),
                ("stackChildPrimaryGrow", "float", false),
                ("stackChildAlignSelf", "StackCounterAlign", false),
                ("gridColumns", "GUIDPositionMap", false),
                ("gridRows", "GUIDPositionMap", false),
                ("gridColumnsSizing", "GUIDGridTrackSizeMap", false),
                ("gridRowsSizing", "GUIDGridTrackSizeMap", false),
                ("gridColumnGap", "float", false),
                ("gridRowGap", "float", false),
                ("gridColumnSpan", "uint", false),
                ("gridRowSpan", "uint", false),
                ("gridColumnAnchor", "GUID", false),
                ("gridRowAnchor", "GUID", false),
                ("gridChildHorizontalAlign", "GridChildAlign", false),
                ("gridChildVerticalAlign", "GridChildAlign", false),
                ("horizontalConstraint", "ConstraintType", false),
                ("verticalConstraint", "ConstraintType", false),
                ("minSize", "OptionalVector", false),
                ("maxSize", "OptionalVector", false),
                ("scrollDirection", "ScrollDirection", false),
                ("scrollBehavior", "ScrollBehavior", false),
                ("key", "string", false),
                ("overrideKey", "GUID", false),
                ("guidPath", "GUIDPath", false),
                ("documentColorProfile", "DocumentColorProfile", false),
                ("overriddenSymbolID", "GUID", false),
                ("symbolData", "SymbolData", false),
                ("componentPropDefs", "ComponentPropDef", true),
                ("componentPropAssignments", "ComponentPropAssignment", true),
                ("componentPropRefs", "ComponentPropRef", true),
                ("variableSetModes", "VariableSetMode", true),
                ("variableSetID", "VariableSetID", false),
                ("variableResolvedType", "VariableResolvedDataType", false),
                ("variableDataValues", "VariableDataValues", false),
                ("variableConsumptionMap", "VariableDataMap", false),
                ("flowStartingPoints", "FlowStartingPoint", true),
                ("prototypeStartNodeID", "GUID", false),
                ("prototypeDevice", "PrototypeDevice", false),
                ("prototypeInteractions", "PrototypeInteraction", true),
                ("prototypeStartingPoint", "PrototypeStartingPoint", false),
                ("backgroundEnabled", "bool", false),
                ("backgroundOpacity", "float", false),
                ("devStatus", "string", false),
            ],
        ),
        (
            "Message",
            2,
            vec![
                ("type", "MessageType", false),
                ("sessionID", "uint", false),
                ("ackID", "uint", false),
                ("nodeChanges", "NodeChange", true),
                ("blobs", "Blob", true),
            ],
        ),
    ];

    // Keep all existing type and field numbers. The optional definitions
    // below match the schema in figma-materials-native-2026-10-08.fig.
    if export_bounds {
        let (_, _, fields) = raw
            .iter_mut()
            .find(|t| t.0 == "ExportSettings")
            .expect("ExportSettings schema");
        fields.push(("useAbsoluteBounds", "bool", false));
    }
    if extended_text {
        raw.push((
            "TextWrapStyle",
            0,
            vec![
                ("AUTO", "", false),
                ("BALANCE", "", false),
                ("PRETTY", "", false),
            ],
        ));
        raw.push((
            "FontVariation",
            2,
            vec![
                ("axisTag", "uint", false),
                ("axisName", "string", false),
                ("value", "float", false),
            ],
        ));
        let (_, _, fields) = raw
            .iter_mut()
            .find(|t| t.0 == "NodeChange")
            .expect("NodeChange schema");
        fields.extend([
            ("fontVariations", "FontVariation", true),
            ("listSpacing", "float", false),
            ("textWrapStyle", "TextWrapStyle", false),
        ]);
    }
    if open_type {
        raw.push((
            "FontVariantNumericFigure",
            0,
            vec![
                ("NORMAL", "", false),
                ("LINING", "", false),
                ("OLDSTYLE", "", false),
            ],
        ));
        raw.push((
            "FontVariantNumericSpacing",
            0,
            vec![
                ("NORMAL", "", false),
                ("PROPORTIONAL", "", false),
                ("TABULAR", "", false),
            ],
        ));
        raw.push((
            "FontVariantNumericFraction",
            0,
            vec![
                ("NORMAL", "", false),
                ("DIAGONAL", "", false),
                ("STACKED", "", false),
            ],
        ));
        raw.push((
            "FontVariantCaps",
            0,
            vec![
                ("NORMAL", "", false),
                ("SMALL", "", false),
                ("ALL_SMALL", "", false),
                ("PETITE", "", false),
                ("ALL_PETITE", "", false),
                ("UNICASE", "", false),
                ("TITLING", "", false),
            ],
        ));
        raw.push((
            "FontVariantPosition",
            0,
            vec![
                ("NORMAL", "", false),
                ("SUB", "", false),
                ("SUPER", "", false),
            ],
        ));
        raw.push((
            "OpenTypeFeature",
            0,
            OPEN_TYPE_FEATURES
                .iter()
                .map(|&name| (name, "", false))
                .collect(),
        ));
        let (_, _, fields) = raw
            .iter_mut()
            .find(|t| t.0 == "NodeChange")
            .expect("NodeChange schema");
        fields.extend([
            (
                "fontVariantNumericFigure",
                "FontVariantNumericFigure",
                false,
            ),
            (
                "fontVariantNumericSpacing",
                "FontVariantNumericSpacing",
                false,
            ),
            (
                "fontVariantNumericFraction",
                "FontVariantNumericFraction",
                false,
            ),
            ("fontVariantCaps", "FontVariantCaps", false),
            ("fontVariantPosition", "FontVariantPosition", false),
            ("toggledOnOTFeatures", "OpenTypeFeature", true),
            ("toggledOffOTFeatures", "OpenTypeFeature", true),
        ]);
    }
    {
        let (_, _, fields) = raw
            .iter_mut()
            .find(|t| t.0 == "NodeChange")
            .expect("NodeChange schema");
        // Page dividers exist in current `.fig` snapshots regardless of the
        // document's other feature gates.
        fields.push(("isPageDivider", "bool", false));
    }
    if internal_pages {
        let (_, _, fields) = raw
            .iter_mut()
            .find(|t| t.0 == "NodeChange")
            .expect("NodeChange schema");
        fields.push(("internalOnly", "bool", false));
    }
    raw.push((
        "StyleType",
        0,
        vec![
            ("NONE", "", false),
            ("FILL", "", false),
            ("STROKE", "", false),
            ("TEXT", "", false),
            ("EFFECT", "", false),
            ("EXPORT", "", false),
            ("GRID", "", false),
            ("ANIMATION", "", false),
        ],
    ));
    raw.push((
        "SharedStyleMasterData",
        2,
        vec![
            ("styleKey", "string", false),
            ("sortPosition", "string", false),
            ("fileKey", "string", false),
        ],
    ));
    raw.push((
        "VariableScope",
        0,
        vec![
            ("ALL_SCOPES", "", false),
            ("TEXT_CONTENT", "", false),
            ("CORNER_RADIUS", "", false),
            ("WIDTH_HEIGHT", "", false),
            ("GAP", "", false),
            ("ALL_FILLS", "", false),
            ("FRAME_FILL", "", false),
            ("SHAPE_FILL", "", false),
            ("TEXT_FILL", "", false),
            ("STROKE", "", false),
            ("STROKE_FLOAT", "", false),
            ("EFFECT_FLOAT", "", false),
            ("EFFECT_COLOR", "", false),
            ("OPACITY", "", false),
            ("FONT_STYLE", "", false),
            ("FONT_FAMILY", "", false),
            ("FONT_SIZE", "", false),
            ("LINE_HEIGHT", "", false),
            ("LETTER_SPACING", "", false),
            ("PARAGRAPH_SPACING", "", false),
            ("PARAGRAPH_INDENT", "", false),
            ("FONT_VARIATIONS", "", false),
            ("TRANSFORM", "", false),
            ("COLOR_OPACITY", "", false),
        ],
    ));
    raw.push((
        "CodeSyntaxPlatform",
        0,
        vec![
            ("WEB", "", false),
            ("ANDROID", "", false),
            ("iOS", "", false),
        ],
    ));
    raw.push((
        "CodeSyntaxMapEntry",
        2,
        vec![
            ("platform", "CodeSyntaxPlatform", false),
            ("value", "string", false),
        ],
    ));
    raw.push((
        "CodeSyntaxMap",
        2,
        vec![("entries", "CodeSyntaxMapEntry", true)],
    ));
    {
        let (_, _, fields) = raw
            .iter_mut()
            .find(|t| t.0 == "NodeChange")
            .expect("NodeChange schema");
        fields.extend([
            ("isFillStyle", "bool", false),
            ("inheritFillStyleID", "GUID", false),
            ("isStrokeStyle", "bool", false),
            ("inheritStrokeStyleID", "GUID", false),
            ("styleType", "StyleType", false),
            ("inheritTextStyleID", "GUID", false),
            ("inheritEffectStyleID", "GUID", false),
            ("inheritGridStyleID", "GUID", false),
            ("version", "string", false),
            ("sharedStyleMasterData", "SharedStyleMasterData", false),
            ("isPublishable", "bool", false),
            ("inheritFillStyleIDForStroke", "GUID", false),
            ("variableModeBySetMap", "VariableModeBySetMap", false),
            ("description", "string", false),
            ("sortPosition", "string", false),
            ("styleIdForFill", "StyleId", false),
            ("styleIdForStrokeFill", "StyleId", false),
            ("styleIdForText", "StyleId", false),
            ("styleIdForEffect", "StyleId", false),
            ("styleIdForGrid", "StyleId", false),
            ("variableScopes", "VariableScope", true),
            ("codeSyntax", "CodeSyntaxMap", false),
            ("isCollectionExtendable", "bool", false),
            ("userFacingVersion", "string", false),
        ]);
    }
    if spatial_3d {
        raw.extend([
            (
                "Transform3DType",
                0,
                vec![("FIXED_ORDER", "", false), ("FREEFORM", "", false)],
            ),
            (
                "TransformOrigin",
                2,
                vec![("x", "Number", false), ("y", "Number", false)],
            ),
            (
                "Scene3D",
                2,
                vec![
                    ("perspective", "float", false),
                    ("preserve3d", "bool", false),
                    ("visible", "bool", false),
                    ("perspectiveOrigin", "TransformOrigin", false),
                ],
            ),
            (
                "FixedOrderTransform3D",
                2,
                vec![
                    ("translateZ", "float", false),
                    ("rotateX", "float", false),
                    ("rotateY", "float", false),
                    ("rotateZ", "float", false),
                ],
            ),
            (
                "Transform3DValue",
                2,
                vec![("fixedOrderTransform3d", "FixedOrderTransform3D", false)],
            ),
            (
                "Transform3D",
                2,
                vec![
                    ("type", "Transform3DType", false),
                    ("backfaceHidden", "bool", false),
                    ("visible", "bool", false),
                    ("value", "Transform3DValue", false),
                ],
            ),
        ]);
        let (_, _, fields) = raw
            .iter_mut()
            .find(|t| t.0 == "NodeChange")
            .expect("NodeChange schema");
        fields.extend([
            ("scene3d", "Scene3D", false),
            ("transform3d", "Transform3D", false),
            ("transformOrigin", "TransformOrigin", false),
        ]);
    }
    if progressive_blur {
        raw.push((
            "BlurOpType",
            0,
            vec![("NORMAL", "", false), ("PROGRESSIVE", "", false)],
        ));
        let (_, _, fields) = raw
            .iter_mut()
            .find(|t| t.0 == "Effect")
            .expect("Effect schema");
        fields.extend([
            ("blurOpType", "BlurOpType", false),
            ("startOffset", "Vector", false),
            ("endOffset", "Vector", false),
            ("startRadius", "float", false),
        ]);
    }
    if dynamic_stroke {
        raw.push((
            "DynamicStrokeSettings",
            2,
            vec![
                ("frequency", "float", false),
                ("wiggle", "float", false),
                ("smoothen", "float", false),
            ],
        ));
        let (_, _, fields) = raw
            .iter_mut()
            .find(|t| t.0 == "NodeChange")
            .expect("NodeChange schema");
        fields.extend([
            ("dynamicStrokeSettings", "DynamicStrokeSettings", false),
            ("strokeSeed", "uint64", false),
        ]);
    }
    if variable_width {
        raw.push((
            "VariableWidthPoint",
            2,
            vec![
                ("position", "float", false),
                ("ascent", "float", false),
                ("descent", "float", false),
                ("segmentId", "int", false),
            ],
        ));
        let (_, _, fields) = raw
            .iter_mut()
            .find(|t| t.0 == "NodeChange")
            .expect("NodeChange schema");
        fields.push(("variableWidthPoints", "VariableWidthPoint", true));
    }
    if slots {
        let (_, _, ptypes) = raw
            .iter_mut()
            .find(|t| t.0 == "ComponentPropType")
            .expect("ComponentPropType schema");
        ptypes.push(("SLOT", "", false));
        let (_, _, pfields) = raw
            .iter_mut()
            .find(|t| t.0 == "ComponentPropNodeField")
            .expect("ComponentPropNodeField schema");
        pfields.push(("SLOT_CONTENT_ID", "", false));
    }
    if borders_take_space {
        let (_, _, fields) = raw
            .iter_mut()
            .find(|t| t.0 == "NodeChange")
            .expect("NodeChange schema");
        fields.push(("bordersTakeSpace", "bool", false));
    }
    if target_aspect_ratio {
        // OptionalVector already exists in the base schema (minSize/maxSize).
        let (_, _, fields) = raw
            .iter_mut()
            .find(|t| t.0 == "NodeChange")
            .expect("NodeChange schema");
        fields.push(("targetAspectRatio", "OptionalVector", false));
    }
    if annotations {
        raw.push(("AnnotationProperty", 2, vec![("type", "string", false)]));
        raw.push((
            "AnnotationCategory",
            2,
            vec![
                ("id", "string", false),
                ("label", "string", false),
                ("color", "string", false),
            ],
        ));
        raw.push((
            "Annotation",
            2,
            vec![
                ("label", "string", false),
                ("labelMarkdown", "string", false),
                ("categoryId", "string", false),
                ("properties", "AnnotationProperty", true),
                ("resolved", "bool", false),
            ],
        ));
        let (_, _, fields) = raw
            .iter_mut()
            .find(|t| t.0 == "NodeChange")
            .expect("NodeChange schema");
        fields.push(("annotations", "Annotation", true));
        fields.push(("annotationCategories", "AnnotationCategory", true));
    }
    if text_typography {
        raw.push((
            "LeadingTrim",
            0,
            vec![("NONE", "", false), ("CAP_HEIGHT", "", false)],
        ));
        raw.push((
            "TextWritingMode",
            0,
            vec![("HORIZONTAL", "", false), ("VERTICAL", "", false)],
        ));
        let (_, _, fields) = raw
            .iter_mut()
            .find(|t| t.0 == "NodeChange")
            .expect("NodeChange schema");
        fields.extend([
            ("leadingTrim", "LeadingTrim", false),
            ("hangingPunctuation", "bool", false),
            ("hangingList", "bool", false),
            ("textWritingMode", "TextWritingMode", false),
        ]);
    }
    if text_direction {
        raw.push((
            "Directionality",
            0,
            vec![("LTR", "", false), ("RTL", "", false)],
        ));
        raw.push((
            "DirectionalityIntent",
            0,
            vec![("IMPLICIT", "", false), ("EXPLICIT", "", false)],
        ));
        raw.push((
            "SourceDirectionality",
            0,
            vec![("AUTO", "", false), ("LTR", "", false), ("RTL", "", false)],
        ));
        let (_, _, fields) = raw
            .iter_mut()
            .find(|t| t.0 == "TextLineData")
            .expect("TextLineData schema");
        fields.extend([
            ("sourceDirectionality", "SourceDirectionality", false),
            ("directionality", "Directionality", false),
            ("directionalityIntent", "DirectionalityIntent", false),
        ]);
    }
    if gradient_interpolation {
        raw.push((
            "InterpolationColorSpace",
            0,
            vec![
                ("DEFAULT", "", false),
                ("OKLAB", "", false),
                ("OKLCH", "", false),
                ("HSL", "", false),
                ("SRGB_LINEAR", "", false),
            ],
        ));
        let (_, _, fields) = raw
            .iter_mut()
            .find(|t| t.0 == "Paint")
            .expect("Paint schema");
        fields.push(("interpolationColorSpace", "InterpolationColorSpace", false));
    }
    if stroke_data {
        raw.push((
            "Stroke",
            2,
            vec![
                ("strokeId", "int", false),
                ("strokeWeight", "float", false),
                ("strokeWeightVar", "VariableData", false),
                ("strokePaint", "Paint", true),
                ("styleIdForStrokeFill", "StyleId", false),
                ("strokeAlign", "StrokeAlign", false),
                ("strokeCap", "StrokeCap", false),
                ("strokeJoin", "StrokeJoin", false),
                ("miterLimit", "float", false),
                ("dashPattern", "float", true),
                ("isDeleted", "bool", false),
                ("dashOffset", "float", false),
            ],
        ));
        raw.push((
            "StrokeData",
            2,
            vec![("strokes", "Stroke", true), ("version", "uint", false)],
        ));
        let (_, _, fields) = raw
            .iter_mut()
            .find(|t| t.0 == "NodeChange")
            .expect("NodeChange schema");
        fields.push(("strokeData", "StrokeData", false));
    }
    if dash_offset {
        let (_, _, fields) = raw
            .iter_mut()
            .find(|t| t.0 == "NodeChange")
            .expect("NodeChange schema");
        fields.push(("dashOffset", "float", false));
    }
    if sketch_semantics {
        let (_, _, fields) = raw
            .iter_mut()
            .find(|t| t.0 == "NodeChange")
            .expect("NodeChange schema");
        fields.extend(SKETCH_SEMANTIC_HINTS.map(|(name, ty)| (name, ty, false)));
    }
    if cut_corners {
        raw.push((
            "FutureoxCornerStyle",
            0,
            vec![
                ("ROUNDED", "", false),
                ("ANGLED", "", false),
                ("INSIDE_SQUARE", "", false),
                ("INSIDE_ARC", "", false),
            ],
        ));
        raw.push((
            "FutureoxCutCorners",
            2,
            vec![
                ("sourceKind", "string", false),
                ("radii", "float", true),
                ("smoothing", "float", false),
                ("uniformStyle", "FutureoxCornerStyle", false),
                ("cornerStyles", "FutureoxCornerStyle", true),
            ],
        ));
        let (_, _, fields) = raw
            .iter_mut()
            .find(|t| t.0 == "NodeChange")
            .expect("NodeChange schema");
        fields.push(("futureoxCutCorners", "FutureoxCutCorners", false));
    }
    if handle_mirroring {
        // The vertex style override table is a NodeChange array, and
        // `handleMirroring` is the only archived home for an anchor's explicit
        // handle constraint. Keep it out of the schema until a vector really
        // needs it, exactly as the other optional fields do.
        raw.push((
            "HandleMirroring",
            0,
            vec![
                ("NONE", "", false),
                ("ANGLE", "", false),
                ("ANGLE_AND_LENGTH", "", false),
            ],
        ));
        let (_, _, fields) = raw
            .iter_mut()
            .find(|t| t.0 == "NodeChange")
            .expect("NodeChange schema");
        fields.push(("handleMirroring", "HandleMirroring", false));
    }
    if futureox_effect_kind {
        let (_, _, fields) = raw
            .iter_mut()
            .find(|t| t.0 == "Effect")
            .expect("Effect schema");
        fields.push(("futureoxEffectKind", "string", false));
    }
    if futureox_stroke_cap {
        // Figma's StrokeCap enum has no Square/Bar endpoint marker values.
        // Keep a valid line cap in strokeCap and archive the exact Futureox
        // marker beside it so re-import preserves the authored endpoints.
        let (_, _, fields) = raw
            .iter_mut()
            .find(|t| t.0 == "NodeChange")
            .expect("NodeChange schema");
        fields.push(("futureoxStrokeCap", "string", false));
    }
    if grid_track_flex {
        let (_, _, fields) = raw
            .iter_mut()
            .find(|t| t.0 == "GridTrackSize")
            .expect("GridTrackSize schema");
        fields.push(("futureoxFlexWeight", "float", false));
    }
    // Ordinals from the saved Figma Kiwi schema in the public prototyping.fig
    // fixture. Keep unrelated exports on their existing schema profile.
    if frame_overlay {
        raw.extend([
            (
                "OverlayPositionType",
                0,
                vec![
                    ("CENTER", "", false),
                    ("TOP_LEFT", "", false),
                    ("TOP_CENTER", "", false),
                    ("TOP_RIGHT", "", false),
                    ("BOTTOM_LEFT", "", false),
                    ("BOTTOM_CENTER", "", false),
                    ("BOTTOM_RIGHT", "", false),
                    ("MANUAL", "", false),
                ],
            ),
            (
                "OverlayBackgroundInteraction",
                0,
                vec![("NONE", "", false), ("CLOSE_ON_CLICK_OUTSIDE", "", false)],
            ),
            (
                "OverlayBackgroundType",
                0,
                vec![("NONE", "", false), ("SOLID_COLOR", "", false)],
            ),
            (
                "OverlayBackgroundAppearance",
                2,
                vec![
                    ("backgroundType", "OverlayBackgroundType", false),
                    ("backgroundColor", "Color", false),
                ],
            ),
        ]);
        raw.iter_mut()
            .find(|(name, _, _)| *name == "NodeChange")
            .unwrap()
            .2
            .extend([
                ("overlayPositionType", "OverlayPositionType", false),
                (
                    "overlayBackgroundInteraction",
                    "OverlayBackgroundInteraction",
                    false,
                ),
                (
                    "overlayBackgroundAppearance",
                    "OverlayBackgroundAppearance",
                    false,
                ),
            ]);
    }
    if draw_features {
        if let Some(node_type) = raw.iter_mut().find(|(name, _, _)| *name == "NodeType") {
            node_type.2.extend([
                ("TEXT_PATH", "", false),
                ("BRUSH", "", false),
                ("TRANSFORM", "", false),
            ]);
        }
        raw.push((
            "TextPathStart",
            2,
            vec![("tValue", "float", false), ("forward", "bool", false)],
        ));
        raw.push((
            "BrushType",
            0,
            vec![("STRETCH", "", false), ("SCATTER", "", false)],
        ));
        raw.push((
            "BrushOrientation",
            0,
            vec![("FORWARD", "", false), ("REVERSE", "", false)],
        ));
        raw.push((
            "ScatterStrokeSettings",
            2,
            vec![
                ("gap", "float", false),
                ("wiggle", "float", false),
                ("angularJitter", "float", false),
                ("rotation", "float", false),
                ("sizeJitter", "float", false),
            ],
        ));
        raw.push((
            "StretchStrokeSettings",
            2,
            vec![("orientation", "BrushOrientation", false)],
        ));
        raw.push((
            "TransformModifierType",
            0,
            vec![
                ("REPEAT", "", false),
                ("SYMMETRY", "", false),
                ("SKEW", "", false),
            ],
        ));
        raw.push((
            "RepeatType",
            0,
            vec![("LINEAR", "", false), ("RADIAL", "", false)],
        ));
        raw.push((
            "EffectAxis",
            0,
            vec![("X", "", false), ("Y", "", false), ("X_AND_Y", "", false)],
        ));
        raw.push((
            "UnitType",
            0,
            vec![("PIXELS", "", false), ("RELATIVE", "", false)],
        ));
        raw.push((
            "RepeatOrder",
            0,
            vec![("FORWARD", "", false), ("REVERSE", "", false)],
        ));
        raw.push((
            "TransformModifier",
            2,
            vec![
                ("type", "TransformModifierType", false),
                ("offset", "Vector", false),
                ("visible", "bool", false),
                ("count", "uint", false),
                ("repeatType", "RepeatType", false),
                ("axis", "EffectAxis", false),
                ("unitType", "UnitType", false),
                ("order", "RepeatOrder", false),
                ("skewX", "float", false),
                ("skewY", "float", false),
            ],
        ));
        raw.iter_mut()
            .find(|(name, _, _)| *name == "NodeChange")
            .unwrap()
            .2
            .extend([
                ("textPathStart", "TextPathStart", false),
                ("strokeBrushGuid", "GUID", false),
                ("scatterStrokeSettings", "ScatterStrokeSettings", false),
                ("stretchStrokeSettings", "StretchStrokeSettings", false),
                ("brushType", "BrushType", false),
                ("transformModifiers", "TransformModifier", true),
            ]);
    }

    let index: HashMap<&str, i64> = raw
        .iter()
        .enumerate()
        .map(|(i, (name, _, _))| (*name, i as i64))
        .collect();
    let resolve_type = |t: &str| -> i64 {
        match t {
            "" => 0,
            "bool" => -1,
            "byte" => -2,
            "int" => -3,
            "uint" => -4,
            "float" => -5,
            "string" => -6,
            "int64" => -7,
            "uint64" => -8,
            custom => *index
                .get(custom)
                .unwrap_or_else(|| panic!("missing export schema type {custom}")),
        }
    };

    raw.into_iter()
        .map(|(name, kind, fields)| TypeDef {
            name: name.to_string(),
            kind,
            fields: fields
                .into_iter()
                .enumerate()
                .map(|(fi, (fname, ftype, array))| FieldDef {
                    name: fname.to_string(),
                    type_id: if kind == 0 { 0 } else { resolve_type(ftype) },
                    array,
                    ordinal: match (name, fname) {
                        ("ExportSettings", "useAbsoluteBounds") => 9,
                        ("NodeChange", "backgroundEnabled") => 116,
                        ("NodeChange", "backgroundOpacity") => 117,
                        ("NodeChange", "fontVariantNumericFigure") => 133,
                        ("NodeChange", "fontVariantNumericSpacing") => 134,
                        ("NodeChange", "fontVariantNumericFraction") => 135,
                        ("NodeChange", "fontVariantCaps") => 136,
                        ("NodeChange", "fontVariantPosition") => 137,
                        ("NodeChange", "internalOnly") => 142,
                        ("NodeChange", "isPageDivider") => 380,
                        ("NodeChange", "isFillStyle") => 157,
                        ("NodeChange", "inheritFillStyleID") => 158,
                        ("NodeChange", "isStrokeStyle") => 161,
                        ("NodeChange", "inheritStrokeStyleID") => 162,
                        ("NodeChange", "styleType") => 163,
                        ("NodeChange", "inheritTextStyleID") => 167,
                        ("NodeChange", "inheritEffectStyleID") => 169,
                        ("NodeChange", "inheritGridStyleID") => 170,
                        ("NodeChange", "version") => 171,
                        ("NodeChange", "sharedStyleMasterData") => 172,
                        ("NodeChange", "isPublishable") => 174,
                        ("NodeChange", "inheritFillStyleIDForStroke") => 185,
                        ("NodeChange", "prototypeStartNodeID") => 140,
                        ("NodeChange", "prototypeDevice") => 184,
                        ("NodeChange", "prototypeInteractions") => 226,
                        ("NodeChange", "prototypeStartingPoint") => 249,
                        ("NodeChange", "overlayPositionType") => 198,
                        ("NodeChange", "overlayBackgroundInteraction") => 200,
                        ("NodeChange", "overlayBackgroundAppearance") => 201,
                        ("NodeChange", "toggledOnOTFeatures") => 205,
                        ("NodeChange", "toggledOffOTFeatures") => 206,
                        ("NodeChange", "fontVariations") => 260,
                        ("NodeChange", "listSpacing") => 264,
                        ("NodeChange", "bordersTakeSpace") => 294,
                        ("NodeType", "TEXT_PATH") => 41,
                        ("NodeType", "BRUSH") => 46,
                        ("NodeType", "TRANSFORM") => 48,
                        ("NodeChange", "textPathStart") => 432,
                        ("NodeChange", "strokeBrushGuid") => 446,
                        ("NodeChange", "scatterStrokeSettings") => 449,
                        ("NodeChange", "stretchStrokeSettings") => 450,
                        ("NodeChange", "brushType") => 452,
                        ("NodeChange", "transformModifiers") => 455,
                        ("NodeChange", "targetAspectRatio") => 423,
                        ("NodeChange", "variableConsumptionMap") => 307,
                        ("NodeChange", "variableSetModes") => 312,
                        ("NodeChange", "variableSetID") => 313,
                        ("NodeChange", "variableResolvedType") => 314,
                        ("NodeChange", "variableDataValues") => 315,
                        ("NodeChange", "variableModeBySetMap") => 316,
                        ("NodeChange", "description") => 318,
                        ("NodeChange", "key") => 319,
                        ("NodeChange", "sortPosition") => 320,
                        ("NodeChange", "leadingTrim") => 322,
                        ("NodeChange", "styleIdForFill") => 332,
                        ("NodeChange", "styleIdForStrokeFill") => 333,
                        ("NodeChange", "styleIdForText") => 334,
                        ("NodeChange", "styleIdForEffect") => 335,
                        ("NodeChange", "styleIdForGrid") => 336,
                        ("NodeChange", "hangingPunctuation") => 337,
                        ("NodeChange", "hangingList") => 339,
                        ("NodeChange", "variableScopes") => 353,
                        ("NodeChange", "codeSyntax") => 358,
                        ("NodeChange", "isCollectionExtendable") => 385,
                        ("NodeChange", "userFacingVersion") => 399,
                        ("NodeChange", "variableWidthPoints") => 447,
                        ("NodeChange", "dynamicStrokeSettings") => 448,
                        ("NodeChange", "strokeSeed") => 482,
                        ("NodeChange", "strokeData") => 571,
                        ("NodeChange", "textWrapStyle") => 594,
                        ("NodeChange", "scene3d") => 600,
                        ("NodeChange", "transform3d") => 601,
                        ("NodeChange", "transformOrigin") => 602,
                        ("NodeChange", "annotations") => 610,
                        ("NodeChange", "annotationCategories") => 611,
                        ("NodeChange", "futureoxCutCorners") => 701,
                        ("NodeChange", "dashOffset") => 702,
                        ("NodeChange", "textWritingMode") => 703,
                        ("NodeChange", "handleMirroring") => 704,
                        ("NodeChange", "futureoxCompoundNonzero") => 705,
                        ("NodeChange", "futureoxScaleSymbol") => 706,
                        ("NodeChange", "futureoxFallbackWeight") => 707,
                        ("NodeChange", "futureoxAutoLineHeight") => 708,
                        ("NodeChange", "futureoxCompoundEvenodd") => 709,
                        ("NodeChange", "futureoxStrokeCap") => 710,
                        ("GridTrackSize", "futureoxFlexWeight") => 3,
                        ("TextLineData", "sourceDirectionality") => 9,
                        ("TextLineData", "directionality") => 12,
                        ("TextLineData", "directionalityIntent") => 13,
                        ("TextLineData", "isLineChecked") => 5,
                        ("Stroke", "strokeJoin") => 9,
                        ("Stroke", "miterLimit") => 10,
                        ("Stroke", "dashPattern") => 11,
                        ("Stroke", "isDeleted") => 14,
                        ("Stroke", "dashOffset") => 20,
                        ("ComponentPropType", "SLOT") => 7,
                        ("ComponentPropDef", "type") => 6,
                        ("ComponentPropRef", "defID") => 2,
                        ("ComponentPropNodeField", "SLOT_CONTENT_ID") => 4,
                        ("ComponentPropRef", "componentPropNodeField") => 4,
                        ("Paint", "imageScaleMode") => 10,
                        ("Paint", "rotation") => 11,
                        ("Paint", "scale") => 12,
                        ("Paint", "paintFilter") => 14,
                        ("Paint", "colorVar") => 21,
                        ("Paint", "stopsVar") => 22,
                        ("Paint", "sourceNodeId") => 26,
                        ("Paint", "patternTileType") => 28,
                        ("Paint", "verticalAlignment") => 29,
                        ("Paint", "horizontalAlignment") => 30,
                        ("Paint", "patternSpacing") => 37,
                        ("Paint", "opacityVar") => 38,
                        ("Paint", "interpolationColorSpace") => 41,
                        ("Message", "blobs") => 6,
                        ("NodeChange", "devStatus") => 711,
                        ("VariableDataType", "EASING") => 22,
                        ("VariableDataType", "TIMING") => 23,
                        ("VariableDataType", "MAP") => 6,
                        ("VariableResolvedDataType", "COLOR") => 4,
                        ("VariableResolvedDataType", "EASING") => 15,
                        ("VariableResolvedDataType", "TIMING") => 16,
                        ("VariableResolvedDataType", "MAP") => 5,
                        ("VariableAnyValue", "easingValue") => 21,
                        ("VariableAnyValue", "mapValue") => 7,
                        ("PrototypeAction", "transitionNodeID") => 1,
                        ("PrototypeAction", "transitionType") => 2,
                        ("PrototypeAction", "transitionDuration") => 3,
                        ("PrototypeAction", "easingType") => 4,
                        ("PrototypeAction", "transitionTimeout") => 5,
                        ("PrototypeAction", "transitionShouldSmartAnimate") => 6,
                        ("PrototypeAction", "connectionType") => 7,
                        ("PrototypeAction", "connectionURL") => 8,
                        ("PrototypeAction", "overlayRelativePosition") => 9,
                        ("PrototypeAction", "navigationType") => 10,
                        ("PrototypeAction", "transitionPreserveScroll") => 11,
                        ("PrototypeAction", "easingFunction") => 12,
                        ("PrototypeAction", "extraScrollOffset") => 13,
                        ("PrototypeAction", "targetVariableID") => 14, ("PrototypeAction", "targetVariable") => 19,
                        ("PrototypeAction", "mediaAction") => 16,
                        ("PrototypeAction", "transitionResetVideoPosition") => 17,
                        ("PrototypeAction", "openUrlInNewTab") => 18,
                        ("PrototypeAction", "targetVariableData") => 20,
                        ("PrototypeAction", "mediaSkipToTime") => 21,
                        ("PrototypeAction", "mediaSkipByAmount") => 22,
                        ("PrototypeAction", "conditionalActions") => 24,
                        ("PrototypeAction", "transitionResetScrollPosition") => 25,
                        ("PrototypeAction", "transitionResetInteractiveComponents") => 26,
                        ("PrototypeAction", "targetVariableSetID") => 27,
                        ("PrototypeAction", "targetVariableModeID") => 28,
                        ("VariableField", "LETTER_SPACING") => 34,
                        ("VariableField", "LINE_HEIGHT") => 36,
                        ("VariableField", "FONT_WEIGHT") => 37,
                        ("VariableField", "GRID_COLUMN_GAP") => 38,
                        ("VariableField", "GRID_ROW_GAP") => 39,
                        _ if kind == 0 => fi as u64,
                        _ => (fi + 1) as u64,
                    },
                })
                .collect(),
        })
        .collect()
}

/// The Blob struct is a Kiwi byte array. Write its length and bytes directly.
fn encode_export_message(
    types: &[TypeDef],
    nodes: Vec<Value>,
    blobs: &[Vec<u8>],
) -> Result<Vec<u8>, Error> {
    let message = types
        .iter()
        .find(|ty| ty.name == "Message")
        .ok_or_else(|| Error::Malformed("missing Message schema".into()))?;
    let nodes = Value::Array(nodes);
    let plan = EncodePlan::new(types, true);
    let mut writer = Writer(Vec::new());
    for field in &message.fields {
        writer.uint(field.ordinal);
        if field.name == "blobs" {
            writer.uint(blobs.len() as u64);
            for blob in blobs {
                writer.uint(blob.len() as u64);
                writer.0.extend_from_slice(blob);
            }
            continue;
        }
        let value = match field.name.as_str() {
            // A saved FIG is a node snapshot. Figma Desktop rejects the
            // live-session JOIN_START message here. Layer GUIDs stay intact.
            "type" => &Value::String("NODE_CHANGES".into()),
            "sessionID" => &Value::from(0),
            "ackID" => &Value::from(0),
            "nodeChanges" => &nodes,
            other => {
                return Err(Error::Unsupported(format!(
                    "unexpected FIG message field {other}"
                )));
            }
        };
        encode_value(&mut writer, &plan, field.type_id, field.array, value)?;
    }
    writer.uint(0);
    Ok(writer.0)
}

fn visit_node_changes<'a>(nodes: &'a [Value], f: &mut impl FnMut(&'a Value)) {
    for n in nodes {
        f(n);
        for (field, table) in [
            ("textData", "styleOverrideTable"),
            ("symbolData", "symbolOverrides"),
            ("vectorData", "styleOverrideTable"),
        ] {
            if let Some(rows) = n
                .get(field)
                .and_then(|v| v.get(table))
                .and_then(Value::as_array)
            {
                visit_node_changes(rows, f);
            }
        }
    }
}

pub fn encode_snapshot(
    node_changes: Vec<Value>,
    blobs: &[Vec<u8>],
    has_internal_page: bool,
) -> Result<Vec<u8>, Error> {
    let mut features = ExportSchemaFeatures {
        internal_pages: has_internal_page,
        ..ExportSchemaFeatures::default()
    };
    let has_open_type_fields = |entry: &Value| {
        entry.get("toggledOnOTFeatures").is_some()
            || entry.get("toggledOffOTFeatures").is_some()
            || entry.get("fontVariantNumericFigure").is_some()
            || entry.get("fontVariantNumericSpacing").is_some()
            || entry.get("fontVariantNumericFraction").is_some()
            || entry.get("fontVariantCaps").is_some()
            || entry.get("fontVariantPosition").is_some()
    };
    let paint_has_interpolation = |paint: &Value| paint.get("interpolationColorSpace").is_some();
    visit_node_changes(&node_changes, &mut |n| {
        if n.get("overlayPositionType").is_some()
            || n.get("overlayBackgroundInteraction").is_some()
            || n.get("overlayBackgroundAppearance").is_some()
        {
            features.frame_overlay = true;
        }
        if n.get("fontVariations").is_some()
            || n.get("listSpacing").is_some()
            || n.get("textWrapStyle").is_some()
        {
            features.extended_text = true;
        }
        if n.get("leadingTrim").is_some()
            || n.get("hangingPunctuation").is_some()
            || n.get("hangingList").is_some()
            || n.get("textWritingMode").is_some()
        {
            features.text_typography = true;
        }
        if n.get("textData")
            .and_then(|td| td.get("lines"))
            .and_then(Value::as_array)
            .is_some_and(|lines| {
                lines.iter().any(|line| {
                    line.get("sourceDirectionality").is_some()
                        || line.get("directionality").is_some()
                        || line.get("directionalityIntent").is_some()
                })
            })
        {
            features.text_direction = true;
        }
        if has_open_type_fields(n) {
            features.open_type = true;
        }
        if n.get("scene3d").is_some()
            || n.get("transform3d").is_some()
            || n.get("transformOrigin").is_some()
        {
            features.spatial_3d = true;
        }
        if n.get("exportSettings")
            .and_then(Value::as_array)
            .is_some_and(|settings| {
                settings
                    .iter()
                    .any(|setting| setting.get("useAbsoluteBounds").is_some())
            })
        {
            features.export_bounds = true;
        }
        if n.get("effects")
            .and_then(Value::as_array)
            .is_some_and(|effects| effects.iter().any(|e| e.get("blurOpType").is_some()))
        {
            features.progressive_blur = true;
        }
        if n.get("dynamicStrokeSettings").is_some() || n.get("strokeSeed").is_some() {
            features.dynamic_stroke = true;
        }
        if n.get("variableWidthPoints").is_some() {
            features.variable_width = true;
        }
        if n.get("componentPropDefs")
            .and_then(Value::as_array)
            .is_some_and(|defs| {
                defs.iter()
                    .any(|d| d.get("type").and_then(Value::as_str) == Some("SLOT"))
            })
            || n.get("componentPropRefs")
                .and_then(Value::as_array)
                .is_some_and(|refs| {
                    refs.iter().any(|r| {
                        r.get("componentPropNodeField").and_then(Value::as_str)
                            == Some("SLOT_CONTENT_ID")
                    })
                })
        {
            features.slots = true;
        }
        if n.get("bordersTakeSpace").is_some() {
            features.borders_take_space = true;
        }
        if n.get("targetAspectRatio").is_some() {
            features.target_aspect_ratio = true;
        }
        if n.get("annotations").is_some() || n.get("annotationCategories").is_some() {
            features.annotations = true;
        }
        if n.get("fillPaints")
            .and_then(Value::as_array)
            .is_some_and(|paints| paints.iter().any(paint_has_interpolation))
            || n.get("strokePaints")
                .and_then(Value::as_array)
                .is_some_and(|paints| paints.iter().any(paint_has_interpolation))
            || n.get("strokeData")
                .and_then(|sd| sd.get("strokes"))
                .and_then(Value::as_array)
                .is_some_and(|strokes| {
                    strokes.iter().any(|st| {
                        st.get("strokePaint")
                            .and_then(Value::as_array)
                            .is_some_and(|paints| paints.iter().any(paint_has_interpolation))
                    })
                })
        {
            features.gradient_interpolation = true;
        }
        if n.get("strokeData").is_some() {
            features.stroke_data = true;
        }
        if n.get("dashOffset").is_some() {
            features.dash_offset = true;
        }
        features.sketch_semantics |= SKETCH_SEMANTIC_HINTS
            .iter()
            .any(|(name, _)| n.get(name).is_some());
        if n.get("futureoxCutCorners").is_some() {
            features.cut_corners = true;
        }
        if n.get("handleMirroring").is_some() {
            features.handle_mirroring = true;
        }
        if n.get("effects")
            .and_then(Value::as_array)
            .is_some_and(|effects| {
                effects
                    .iter()
                    .any(|e| e.get("futureoxEffectKind").is_some())
            })
        {
            features.futureox_effect_kind = true;
        }
        if n.get("futureoxStrokeCap").is_some() {
            features.futureox_stroke_cap = true;
        }
        for key in ["gridColumnsSizing", "gridRowsSizing"] {
            if n.get(key)
                .and_then(|v| v.get("entries"))
                .and_then(Value::as_array)
                .is_some_and(|entries| {
                    entries.iter().any(|e| {
                        e.get("trackSize")
                            .and_then(|t| t.get("futureoxFlexWeight"))
                            .is_some()
                    })
                })
            {
                features.grid_track_flex = true;
            }
        }
        if n.get("type")
            .and_then(Value::as_str)
            .is_some_and(|t| matches!(t, "TEXT_PATH" | "BRUSH" | "TRANSFORM"))
            || n.get("textPathStart").is_some()
            || n.get("strokeBrushGuid").is_some()
            || n.get("brushType").is_some()
            || n.get("scatterStrokeSettings").is_some()
            || n.get("stretchStrokeSettings").is_some()
            || n.get("transformModifiers").is_some()
        {
            features.draw_features = true;
        }
    });
    let schema = cached_export_schema(features);
    let msg_bytes = encode_export_message(&schema.0, node_changes, blobs)?;
    let msg_deflated = miniz_oxide::deflate::compress_to_vec(&msg_bytes, 6);

    let mut canvas_fig = Vec::with_capacity(20 + schema.1.len() + msg_deflated.len());
    canvas_fig.extend_from_slice(b"fig-kiwi");
    canvas_fig.extend_from_slice(&FIG_KIWI_VERSION.to_le_bytes());
    canvas_fig.extend_from_slice(&(schema.1.len() as u32).to_le_bytes());
    canvas_fig.extend_from_slice(&schema.1);
    canvas_fig.extend_from_slice(&(msg_deflated.len() as u32).to_le_bytes());
    canvas_fig.extend_from_slice(&msg_deflated);
    Ok(canvas_fig)
}

#[cfg(test)]
mod schema_ordinals {
    use super::{
        ExportSchemaFeatures, SKETCH_SEMANTIC_HINTS, build_export_schema, encode_snapshot,
    };
    use std::collections::HashSet;

    fn all_features(spatial_3d: bool) -> ExportSchemaFeatures {
        ExportSchemaFeatures {
            extended_text: true,
            text_typography: true,
            text_direction: true,
            open_type: true,
            export_bounds: true,
            internal_pages: true,
            spatial_3d,
            progressive_blur: true,
            dynamic_stroke: true,
            variable_width: true,
            slots: true,
            borders_take_space: true,
            annotations: true,
            gradient_interpolation: true,
            stroke_data: true,
            dash_offset: true,
            cut_corners: true,
            handle_mirroring: true,
            futureox_effect_kind: true,
            futureox_stroke_cap: true,
            sketch_semantics: true,
            frame_overlay: true,
            target_aspect_ratio: true,
            draw_features: true,
            grid_track_flex: true,
        }
    }

    fn ordinal(type_name: &str, field: &str) -> u64 {
        let types = build_export_schema(all_features(false));
        types
            .iter()
            .find(|ty| ty.name == type_name)
            .unwrap()
            .fields
            .iter()
            .find(|item| item.name == field)
            .unwrap()
            .ordinal
    }

    #[test]
    fn target_aspect_ratio_field_is_feature_gated_at_figma_ordinal_423() {
        let node_field = |features: ExportSchemaFeatures| {
            build_export_schema(features)
                .into_iter()
                .find(|ty| ty.name == "NodeChange")
                .unwrap()
                .fields
                .into_iter()
                .find(|field| field.name == "targetAspectRatio")
        };
        assert!(node_field(ExportSchemaFeatures::default()).is_none());
        let field = node_field(ExportSchemaFeatures {
            target_aspect_ratio: true,
            ..ExportSchemaFeatures::default()
        })
        .expect("targetAspectRatio schema field");
        assert_eq!(field.ordinal, 423);
        assert!(!field.array);

        let without = encode_snapshot(vec![serde_json::json!({"name": "Plain"})], &[], false)
            .expect("snapshot without aspect ratio");
        let with = encode_snapshot(
            vec![serde_json::json!({
                "name": "Locked",
                "targetAspectRatio": {"value": {"x": 100.0, "y": 50.0}},
            })],
            &[],
            false,
        )
        .expect("snapshot with aspect ratio");
        assert!(!without.is_empty());
        assert!(!with.is_empty());
        let repeated = encode_snapshot(vec![serde_json::json!({"name": "Plain"})], &[], false)
            .expect("cached schema snapshot");
        assert_eq!(without, repeated);
    }

    #[test]
    fn any_sketch_semantics_hint_alone_selects_the_hint_fields() {
        for (name, ty) in SKETCH_SEMANTIC_HINTS {
            let sample = match ty {
                "bool" => serde_json::json!(true),
                "float" => serde_json::json!(400.5),
                _ => serde_json::json!("24"),
            };
            let node = serde_json::json!({ name: sample });
            let encoded = encode_snapshot(vec![node], &[], false);
            assert!(
                encoded.is_ok(),
                "{name} alone must be encodable: {encoded:?}"
            );
        }
    }

    #[test]
    fn local_variables_and_styles_use_figma_desktop_field_ids() {
        assert_eq!(ordinal("NodeType", "RECTANGLE"), 10);
        assert_eq!(ordinal("NodeType", "SECTION"), 25);
        assert_eq!(ordinal("NodeType", "VARIABLE"), 28);
        assert_eq!(ordinal("NodeType", "VARIABLE_SET"), 31);
        assert_eq!(ordinal("VariableResolvedDataType", "COLOR"), 4);
        assert_eq!(ordinal("VariableDataType", "ALIAS"), 3);
        assert_eq!(ordinal("VariableDataType", "COLOR"), 4);
        assert_eq!(ordinal("StyleType", "FILL"), 1);
        assert_eq!(ordinal("DocumentColorProfile", "LEGACY"), 0);
        assert_eq!(ordinal("DocumentColorProfile", "SRGB"), 1);
        assert_eq!(ordinal("DocumentColorProfile", "DISPLAY_P3"), 2);
        assert_eq!(ordinal("PaintFilterMessage", "exposure"), 5);
        assert_eq!(ordinal("PaintFilterMessage", "detail"), 4);
        assert_eq!(ordinal("PaintFilterMessage", "vignette"), 6);
        assert_eq!(ordinal("PaintFilterMessage", "brightness"), 10);
        assert_eq!(ordinal("PrototypeEvent", "keyTrigger"), 4);
        assert_eq!(ordinal("KeyTrigger", "keyCodes"), 1);
        assert_eq!(ordinal("TriggerDevice", "KEYBOARD"), 0);
        assert_eq!(ordinal("BlendMode", "PLUS_DARKER"), 20);
        assert_eq!(ordinal("BlendMode", "PLUS_LIGHTER"), 21);
        assert_eq!(ordinal("StrokeCap", "CIRCLE_FILLED"), 14);
        assert_eq!(ordinal("StrokeCap", "SQUARE_FILLED"), 21);
        assert_eq!(ordinal("StrokeCap", "BAR"), 22);
        assert_eq!(ordinal("EasingType", "CUSTOM_CUBIC"), 7);
        assert_eq!(ordinal("EasingType", "GENTLE_SPRING"), 9);
        assert_eq!(ordinal("VariableDataType", "TIMING"), 23);
        assert_eq!(ordinal("VariableResolvedDataType", "EASING"), 15);
        assert_eq!(ordinal("VariableResolvedDataType", "TIMING"), 16);
        assert_eq!(ordinal("VariableAnyValue", "easingValue"), 21);
        assert_eq!(ordinal("TransitionEasingAnyValue", "bezierEasing"), 2);
        assert_eq!(ordinal("NodeChange", "devStatus"), 711);
        assert_eq!(ordinal("Paint", "imageScaleMode"), 10);
        assert_eq!(ordinal("Paint", "rotation"), 11);
        assert_eq!(ordinal("Paint", "scale"), 12);
        assert_eq!(ordinal("Paint", "paintFilter"), 14);
        assert_eq!(ordinal("Paint", "colorVar"), 21);
        assert_eq!(ordinal("Message", "blobs"), 6); assert_eq!(ordinal("PrototypeAction", "targetVariable"), 19);
        assert_eq!(ordinal("NodeChange", "internalOnly"), 142);
        assert_eq!(ordinal("NodeChange", "isFillStyle"), 157);
        assert_eq!(ordinal("NodeChange", "inheritFillStyleID"), 158);
        assert_eq!(ordinal("NodeChange", "isStrokeStyle"), 161);
        assert_eq!(ordinal("NodeChange", "inheritStrokeStyleID"), 162);
        assert_eq!(ordinal("NodeChange", "prototypeStartNodeID"), 140);
        assert_eq!(ordinal("NodeChange", "prototypeDevice"), 184);
        assert_eq!(ordinal("NodeChange", "prototypeInteractions"), 226);
        assert_eq!(ordinal("NodeChange", "prototypeStartingPoint"), 249);
        assert_eq!(ordinal("TransitionType", "MOVE_FROM_LEFT"), 11);
        assert_eq!(ordinal("TransitionType", "SLIDE_OUT_TO_TOP"), 17);
        assert_eq!(ordinal("TransitionType", "MAGIC_MOVE"), 23);
        assert_eq!(ordinal("TransitionType", "SCROLL_ANIMATE"), 25);
        assert_eq!(ordinal("EasingType", "GENTLE_SPRING"), 9);
        assert_eq!(ordinal("EasingType", "SPRING_PRESET_THREE"), 13);
        assert_eq!(ordinal("NodeChange", "overlayPositionType"), 198);
        assert_eq!(ordinal("NodeChange", "overlayBackgroundInteraction"), 200);
        assert_eq!(ordinal("NodeChange", "overlayBackgroundAppearance"), 201);
        assert_eq!(ordinal("OverlayPositionType", "BOTTOM_RIGHT"), 6);
        assert_eq!(ordinal("OverlayBackgroundAppearance", "backgroundColor"), 2);
        assert_eq!(ordinal("NodeChange", "styleType"), 163);
        assert_eq!(ordinal("NodeChange", "version"), 171);
        assert_eq!(ordinal("NodeChange", "sharedStyleMasterData"), 172);
        assert_eq!(ordinal("NodeChange", "isPublishable"), 174);
        assert_eq!(ordinal("NodeChange", "variableConsumptionMap"), 307);
        assert_eq!(ordinal("NodeChange", "variableSetModes"), 312);
        assert_eq!(ordinal("NodeChange", "variableSetID"), 313);
        assert_eq!(ordinal("NodeChange", "variableResolvedType"), 314);
        assert_eq!(ordinal("NodeChange", "variableDataValues"), 315);
        assert_eq!(ordinal("NodeChange", "variableModeBySetMap"), 316);
        assert_eq!(ordinal("NodeChange", "key"), 319);
        assert_eq!(ordinal("NodeChange", "sortPosition"), 320);
        assert_eq!(ordinal("NodeChange", "styleIdForFill"), 332);
        assert_eq!(ordinal("NodeChange", "styleIdForStrokeFill"), 333);
        assert_eq!(ordinal("NodeChange", "styleIdForText"), 334);
        assert_eq!(ordinal("NodeChange", "styleIdForEffect"), 335);
        assert_eq!(ordinal("NodeChange", "isCollectionExtendable"), 385);
        assert_eq!(ordinal("NodeChange", "userFacingVersion"), 399);
        assert_eq!(ordinal("VariableDataMapEntry", "nodeField"), 1);
        assert_eq!(ordinal("VariableDataMapEntry", "variableData"), 2);
        assert_eq!(ordinal("VariableDataMapEntry", "variableField"), 3);
        assert_eq!(ordinal("VariableField", "OPACITY"), 31);
        assert_eq!(ordinal("VariableField", "LETTER_SPACING"), 34);
        assert_eq!(ordinal("VariableField", "LINE_HEIGHT"), 36);
        assert_eq!(ordinal("VariableScope", "STROKE"), 9);
        assert_eq!(ordinal("VariableScope", "COLOR_OPACITY"), 23);

        assert_eq!(ordinal("NodeChange", "targetAspectRatio"), 423);
        assert_eq!(ordinal("NodeType", "TEXT_PATH"), 41);
        assert_eq!(ordinal("NodeType", "BRUSH"), 46);
        assert_eq!(ordinal("NodeType", "TRANSFORM"), 48);
        assert_eq!(ordinal("NodeChange", "textPathStart"), 432);
        assert_eq!(ordinal("NodeChange", "strokeBrushGuid"), 446);
        assert_eq!(ordinal("NodeChange", "scatterStrokeSettings"), 449);
        assert_eq!(ordinal("NodeChange", "stretchStrokeSettings"), 450);
        assert_eq!(ordinal("NodeChange", "brushType"), 452);
        assert_eq!(ordinal("NodeChange", "transformModifiers"), 455);
        assert_eq!(ordinal("NodeChange", "variableWidthPoints"), 447);
        assert_eq!(ordinal("NodeChange", "dynamicStrokeSettings"), 448);
        assert_eq!(ordinal("NodeChange", "strokeSeed"), 482);
        assert_eq!(ordinal("ComponentPropType", "COLOR"), 2);
        assert_eq!(ordinal("ComponentPropType", "INSTANCE_SWAP"), 3);
        assert_eq!(ordinal("ComponentPropType", "VARIANT"), 4);
        assert_eq!(ordinal("ComponentPropType", "SLOT"), 7);
        assert_eq!(ordinal("ComponentPropDef", "type"), 6);
        assert_eq!(ordinal("ComponentPropRef", "defID"), 2);
        assert_eq!(ordinal("ComponentPropNodeField", "SLOT_CONTENT_ID"), 4);
        assert_eq!(ordinal("ComponentPropRef", "componentPropNodeField"), 4);
        assert_eq!(ordinal("ExportSettings", "useAbsoluteBounds"), 9);
        assert_eq!(ordinal("NodeChange", "leadingTrim"), 322);
        assert_eq!(ordinal("NodeChange", "hangingPunctuation"), 337);
        assert_eq!(ordinal("NodeChange", "hangingList"), 339);
        assert_eq!(ordinal("NodeChange", "strokeData"), 571);
        assert_eq!(ordinal("NodeChange", "futureoxCutCorners"), 701);
        assert_eq!(ordinal("NodeChange", "dashOffset"), 702);
        assert_eq!(ordinal("NodeChange", "futureoxCompoundNonzero"), 705);
        assert_eq!(ordinal("NodeChange", "futureoxScaleSymbol"), 706);
        assert_eq!(ordinal("NodeChange", "futureoxFallbackWeight"), 707);
        assert_eq!(ordinal("NodeChange", "futureoxAutoLineHeight"), 708);
        assert_eq!(ordinal("NodeChange", "futureoxCompoundEvenodd"), 709);
        assert_eq!(ordinal("NodeChange", "futureoxStrokeCap"), 710);
        assert_eq!(ordinal("NodeChange", "textWritingMode"), 703);
        assert_eq!(ordinal("Paint", "interpolationColorSpace"), 41);
        assert_eq!(ordinal("TextLineData", "sourceDirectionality"), 9);
        assert_eq!(ordinal("Stroke", "strokeJoin"), 9);
        assert_eq!(ordinal("Stroke", "miterLimit"), 10);
        assert_eq!(ordinal("Stroke", "dashPattern"), 11);
        assert_eq!(ordinal("Stroke", "isDeleted"), 14);
        assert_eq!(ordinal("Stroke", "dashOffset"), 20);

        for ty in build_export_schema(all_features(true)) {
            let mut seen_ordinals = HashSet::new();
            let mut seen_names = HashSet::new();
            for field in &ty.fields {
                assert!(
                    seen_names.insert(field.name.clone()),
                    "duplicate field name {}.{}",
                    ty.name,
                    field.name
                );
                assert!(
                    seen_ordinals.insert(field.ordinal),
                    "duplicate ordinal {} on {}.{}",
                    field.ordinal,
                    ty.name,
                    field.name
                );
            }
        }
    }
}
