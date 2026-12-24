//! Pure Unicode default-ignorable and DirectWrite-style script preference
//! tables for host platform font fallback ordering.

/// Unicode `Default_Ignorable_Code_Point` property (UAX #44 / DerivedCoreProperties).
/// Standalone default-ignorable code points have zero advance and paint no ink
/// (never falling through to `.notdef`), while remaining addressable in UTF-16
/// caret/cluster ranges and participating in ZWJ / Variation-Selector shaping.
pub(super) fn is_default_ignorable(c: char) -> bool {
    matches!(
        c as u32,
        0x00AD                  // SOFT HYPHEN
        | 0x034F                // COMBINING GRAPHEME JOINER
        | 0x061C                // ARABIC LETTER MARK
        | 0x115F..=0x1160       // HANGUL CHOSEONG / JUNGSEONG FILLER
        | 0x17B4..=0x17B5       // KHMER VOWEL INHERENT AQ / AA
        | 0x180B..=0x180F       // MONGOLIAN FREE VARIATION SELECTORS & MVS
        | 0x200B..=0x200F       // ZWSP, ZWNJ, ZWJ, LRM, RLM
        | 0x202A..=0x202E       // BiDi LRE, RLE, PDF, LRO, RLO
        | 0x2060..=0x206F       // WORD JOINER, invisible operators, BiDi isolates
        | 0x3164                // HANGUL FILLER
        | 0xFE00..=0xFE0F       // VARIATION SELECTORS VS1..VS16
        | 0xFEFF                // ZERO WIDTH NO-BREAK SPACE (BOM)
        | 0xFFA0                // HALFWIDTH HANGUL FILLER
        | 0xFFF0..=0xFFF8       // Specials default-ignorables
        | 0x1BCA0..=0x1BCA3     // Shorthand format controls
        | 0x1D173..=0x1D17A     // Musical symbol beam/tie/slur controls
        | 0xE0000..=0xE0FFF     // Tags & Variation Selectors Supplement (VS17..VS256)
    )
}

pub(super) fn is_ignorable_or_control(c: char) -> bool {
    c.is_control() || is_default_ignorable(c)
}

pub(super) enum PlatformScriptPreference {
    Ordered(&'static [&'static str]),
    CjkHan,
    None,
}

pub(super) fn is_cjk_han_platform_family(key: &str) -> bool {
    matches!(
        key,
        "microsoftyaheiui"
            | "microsoftyahei"
            | "microsoftjhengheiui"
            | "microsoftjhenghei"
            | "notosanscjksc"
            | "notosanscjktc"
            | "yugothicui"
            | "yugothic"
            | "notosanscjkjp"
            | "malgungothic"
            | "notosanscjkkr"
    )
}

/// UTS #51 `Emoji_Presentation=Yes` ranges plus keycap/pictographic blocks so
/// emoji clusters prioritize `Segoe UI Emoji` / `Noto Color Emoji` ahead of
/// `Segoe UI Symbol` and CJK fullwidth symbol tables.
pub(super) fn is_default_emoji_presentation(c: char) -> bool {
    matches!(
        c as u32,
        0x231A..=0x231B
        | 0x23E9..=0x23EC
        | 0x23F0
        | 0x23F3
        | 0x25FD..=0x25FE
        | 0x2614..=0x2615
        | 0x2648..=0x2653
        | 0x267F
        | 0x2693
        | 0x26A1
        | 0x26AA..=0x26AB
        | 0x26BD..=0x26BE
        | 0x26C4..=0x26C5
        | 0x26CE
        | 0x26D4
        | 0x26EA
        | 0x26F2..=0x26F3
        | 0x26F5
        | 0x26FA
        | 0x26FD
        | 0x2705
        | 0x270A..=0x270B
        | 0x2728
        | 0x274C
        | 0x274E
        | 0x2753..=0x2755
        | 0x2757
        | 0x2795..=0x2797
        | 0x27B0
        | 0x27BF
        | 0x2B1B..=0x2B1C
        | 0x2B50
        | 0x2B55
        | 0x1F004
        | 0x1F0CF
        | 0x1F18E
        | 0x1F191..=0x1F19A
        | 0x1F1E6..=0x1F1FF
        | 0x1F201..=0x1F251
        | 0x1F300..=0x1F6FF
        | 0x1F7E0..=0x1F7EB
        | 0x1F900..=0x1FAFF
    )
}

/// DirectWrite-style script-to-family priority for host platform fallbacks.
/// Script-specialized OS faces are tried first for their script; all remaining
/// installed platform families still follow in host-declared order.
pub(super) fn cluster_platform_script_preference(cluster: &str) -> PlatformScriptPreference {
    const EMOJI: &[&str] = &[
        "segoeuiemoji",
        "notocoloremoji",
        "applecoloremoji",
        "applesymbols",
        "segoeuisymbol",
    ];
    const TEXT_SYMBOL: &[&str] = &[
        "applesymbols",
        "segoeuisymbol",
        "segoeui",
        "tahoma",
        "dejavusans",
        "segoeuiemoji",
        "notocoloremoji",
    ];
    const INDIC: &[&str] = &["nirmalaui", "kohinoordevanagari"];
    const THAI: &[&str] = &["leelawadeeui", "thonburi", "tahoma"];
    const LAO: &[&str] = &["leelawadeeui", "laoui"];
    const KHMER: &[&str] = &["leelawadeeui", "khmerui"];
    const MYANMAR: &[&str] = &["myanmartext"];
    const JAVANESE: &[&str] = &["javanesetext"];
    const AFRICAN: &[&str] = &["ebrima"];
    const SYLLABICS_CHEROKEE: &[&str] = &["gadugi"];
    const HISTORIC: &[&str] = &["segoeuihistoric"];
    const RTL_SEMITIC: &[&str] = &[
        "geezapro",
        "sfarabic",
        "segoeui",
        "tahoma",
        "dejavusans",
        "arial",
    ];
    const EUROPEAN: &[&str] = &["segoeui", "tahoma", "dejavusans", "arial"];
    const HANGUL: &[&str] = &["malgungothic", "notosanscjkkr", "applegothic"];
    const KANA: &[&str] = &["yugothicui", "yugothic", "notosanscjkjp"];

    if cluster.contains('\u{fe0e}') {
        return PlatformScriptPreference::Ordered(TEXT_SYMBOL);
    }
    if cluster.contains('\u{fe0f}') || cluster.contains('\u{20e3}') {
        return PlatformScriptPreference::Ordered(EMOJI);
    }
    let Some(base) = cluster.chars().find(|&c| !is_ignorable_or_control(c)) else {
        return PlatformScriptPreference::None;
    };
    if is_default_emoji_presentation(base) {
        return PlatformScriptPreference::Ordered(EMOJI);
    }
    match base as u32 {
        0x0900..=0x0DFF | 0x1CD0..=0x1CFF | 0xA8E0..=0xA8FF | 0x11000..=0x1107F => {
            PlatformScriptPreference::Ordered(INDIC)
        }
        0x0E00..=0x0E7F => PlatformScriptPreference::Ordered(THAI),
        0x0E80..=0x0EFF => PlatformScriptPreference::Ordered(LAO),
        0x1780..=0x17FF | 0x19E0..=0x19FF => PlatformScriptPreference::Ordered(KHMER),
        0x1000..=0x109F | 0xA9E0..=0xA9FF | 0xAA60..=0xAA7F => {
            PlatformScriptPreference::Ordered(MYANMAR)
        }
        0xA980..=0xA9DF => PlatformScriptPreference::Ordered(JAVANESE),
        0x07C0..=0x07FF
        | 0x1200..=0x139F
        | 0x2D30..=0x2DDF
        | 0xA500..=0xA63F
        | 0xA6A0..=0xA6FF
        | 0xAB00..=0xAB2F
        | 0x10480..=0x104AF
        | 0x1E900..=0x1E95F => PlatformScriptPreference::Ordered(AFRICAN),
        0x13A0..=0x167F | 0x18B0..=0x18FF | 0xAB70..=0xABBF => {
            PlatformScriptPreference::Ordered(SYLLABICS_CHEROKEE)
        }
        0x10300..=0x1047F | 0x10800..=0x10BFF | 0x12000..=0x1254F | 0x13000..=0x1342F => {
            PlatformScriptPreference::Ordered(HISTORIC)
        }
        0x0590..=0x07BF | 0x08A0..=0x08FF | 0xFB1D..=0xFDFF | 0xFE70..=0xFEFE => {
            PlatformScriptPreference::Ordered(RTL_SEMITIC)
        }
        0x0021..=0x058F
        | 0x10A0..=0x10FF
        | 0x1C80..=0x1CBF
        | 0x1D00..=0x1FFF
        | 0x2C60..=0x2C7F
        | 0xA640..=0xA69F
        | 0xA720..=0xA7FF => PlatformScriptPreference::Ordered(EUROPEAN),
        0x1100..=0x11FF | 0x3130..=0x318F | 0xA960..=0xA97F | 0xAC00..=0xD7FF => {
            PlatformScriptPreference::Ordered(HANGUL)
        }
        0x3040..=0x30FF | 0x31F0..=0x31FF | 0xFF65..=0xFF9F => {
            PlatformScriptPreference::Ordered(KANA)
        }
        0x2E80..=0x303F
        | 0x3400..=0x4DBF
        | 0x4E00..=0x9FFF
        | 0xF900..=0xFAFF
        | 0x20000..=0x323AF => PlatformScriptPreference::CjkHan,
        0x2190..=0x2BFF | 0x1F000..=0x1FAFF => PlatformScriptPreference::Ordered(EMOJI),
        _ => PlatformScriptPreference::None,
    }
}
