use super::*;

pub(super) fn sketch_font_line_box(style: &TextStyle) -> bool {
    // Sketch leaves an unspecified line box on the font's own metrics.
    // The editor default 1.35 stays in force once a line height is authored.
    style.line_height_auto && (style.line_height - 1.35).abs() <= 1e-9
}

pub(super) fn sketch_quartz_advances(style: &TextStyle) -> bool {
    matches!(
        style.line_box_baseline.as_str(),
        "nearest-point" | "sketch-font-leading" | "sketch-fixed-advance"
    ) || sketch_font_line_box(style)
}

// Inspect the selected face in the collection. A host alias can map the
// requested name to a substitute with different metrics.
pub(super) fn is_appkit_helvetica(face: &ttf_parser::Face<'_>) -> bool {
    face.line_gap() == 0
        && i32::from(face.ascender()) - i32::from(face.descender())
            == i32::from(face.units_per_em())
        && matches!(
            face_name_value(face, &[ttf_parser::name_id::POST_SCRIPT_NAME]).as_deref(),
            Some(
                "Helvetica"
                    | "Helvetica-Bold"
                    | "Helvetica-Oblique"
                    | "Helvetica-BoldOblique"
                    | "Helvetica-Light"
                    | "Helvetica-LightOblique"
            )
        )
}

impl Fonts {
    pub(super) fn sketch_auto_line_metrics(
        &self,
        style: &TextStyle,
        glyphs: &[Glyph],
        ascent: f64,
        natural: f64,
    ) -> (f64, f64) {
        let helvetica = |id: &str| {
            self.local
                .faces
                .get(id)
                .is_some_and(|f| f.is_appkit_helvetica)
        };
        if style.writing_mode == "horizontal"
            && style.line_box_baseline.is_empty()
            && glyphs.first().map_or_else(
                || helvetica(&style.font_id),
                |first| {
                    helvetica(&first.font_id)
                        && glyphs
                            .iter()
                            .all(|g| g.font_id == first.font_id || helvetica(&g.font_id))
                },
            )
        {
            // AppKit gives classic Helvetica synthetic leading even though
            // its hhea line gap is zero. Snap the top and bottom first,
            // then put one fifth of that span above the glyphs. At 28 pt
            // this yields a 28 pt baseline and a 34 pt line advance (#7544).
            let top = (ascent + 0.5).floor();
            let span = top - (ascent - natural + 0.5).floor();
            if span > 0. {
                let leading = (span / 5.).round();
                return (top + leading, span + leading);
            }
        }
        // Other Sketch faces snap the baseline and advance independently.
        let height = natural.round_ties_even();
        (
            ascent.round_ties_even(),
            if height > 0. { height } else { natural },
        )
    }
}

fn read_be_u16(data: &[u8], offset: usize) -> Option<u16> {
    let bytes = data.get(offset..offset + 2)?;
    Some(u16::from_be_bytes([bytes[0], bytes[1]]))
}

/// the snapped ink baseline. OpenType `post.underlinePosition` is the top of
/// the stroke. Figma's derived decoration rect uses the PostScript center
/// (that top minus half the thickness, y-up) as the filled rectangle's top.
/// Poppins Bold 2.000 at 13px in the 01-material-sample `.fig` fixture ("U"): position -125,
/// thickness 50, snapped baseline 14, rect y 15.95, h 0.65.
pub(super) fn figma_post_underline(
    face: &futureox_design_text::ShapingFace,
    size: f64,
) -> Option<(f64, f64)> {
    let metrics = face.underline_metrics()?;
    let units = f64::from(face.units_per_em());
    if units <= 0. || metrics.thickness <= 0 || !size.is_finite() || size <= 0. {
        return None;
    }
    let scale = size / units;
    let thickness = f64::from(metrics.thickness) * scale;
    let top = (f64::from(-metrics.position) + f64::from(metrics.thickness) * 0.5) * scale;
    (thickness.is_finite() && top.is_finite() && thickness > 0. && thickness < 4096.)
        .then_some((top, thickness))
}

pub(super) fn figma_underline_for(
    fonts: &Fonts,
    glyph: &Glyph,
    cache: &mut Option<(String, u32, u64, f64, f64)>,
) -> Option<(f64, f64)> {
    let weight = glyph.weight.to_bits();
    let size = glyph.size.to_bits();
    if glyph.vars.is_empty() {
        if let Some((id, cached_weight, cached_size, top, thickness)) = cache {
            if id == &glyph.font_id && *cached_weight == weight && *cached_size == size {
                return Some((*top, *thickness));
            }
        }
    }
    let parsed = fonts
        .face_with(&glyph.font_id, glyph.weight, &glyph.vars)
        .ok()?;
    let got = figma_post_underline(parsed.borrow_face(), glyph.size)?;
    if glyph.vars.is_empty() {
        *cache = Some((glyph.font_id.clone(), weight, size, got.0, got.1));
    }
    Some(got)
}

pub(super) const SKETCH_SYSTEM_TEXT_ASCENT: f64 = 15.46875 / 16.;
pub(super) const SKETCH_HAN_DISPLAY_ASCENT: f64 = 17.1990966796875 / 20.;

pub(super) fn sketch_fallback_ascent(character: char, size: f64) -> Option<f64> {
    // Missing faces in Sketch's explicit line boxes use the macOS UI metrics.
    // The simplified Chinese UI fallback switches to its display face at 20 pt.
    // These ascenders were measured with CoreText at 16, 20, 26 and 46 pt.
    if is_sketch_han(character) {
        Some(
            size * if size < 20. {
                SKETCH_SYSTEM_TEXT_ASCENT
            } else {
                SKETCH_HAN_DISPLAY_ASCENT
            },
        )
    } else if character.is_ascii_graphic() {
        Some(size * SKETCH_SYSTEM_TEXT_ASCENT)
    } else {
        None
    }
}

pub(super) fn sketch_han_scale(size: f64) -> (f64, f64) {
    // Match the PingFang UI advance and approximate its glyph height relative
    // to Noto Sans SC. The scales come from CoreText advances and path bounds
    // for ordinary Han at 12–46 pt. Keep the same baseline and wrap decisions.
    if size < 20. {
        (0.9922178988326848, 0.955)
    } else {
        let optical = (size.clamp(20., 46.) - 20.) / 26.;
        (
            0.9577067669172932 + optical * (0.9445488721804511 - 0.9577067669172932),
            0.93,
        )
    }
}

// CoreText's regular UI face uses proportional figures. The old fallback
// gave every digit the same width, which is especially visible in clocks.
// Columns are normalized advance, ink left, ink right, and ink ascent at
// 16 pt (UI text), 20 pt and 26 pt (display optical sizes).
pub(super) const SKETCH_UI_FIGURES: [[[f64; 4]; 14]; 3] = [
    [
        [0.624, 0.063, 0.565, 0.719],
        [0.444, 0.064, 0.339, 0.705],
        [0.583, 0.068, 0.529, 0.716],
        [0.607, 0.069, 0.563, 0.716],
        [0.624, 0.057, 0.586, 0.705],
        [0.598, 0.069, 0.552, 0.705],
        [0.626, 0.063, 0.565, 0.719],
        [0.550, 0.047, 0.514, 0.705],
        [0.619, 0.063, 0.570, 0.716],
        [0.626, 0.064, 0.566, 0.719],
        [0.277, 0.085, 0.212, 0.500],
        [0.277, 0.058, 0.197, 0.099],
        [0.906, 0.066, 0.859, 0.714],
        [0.277, 0.085, 0.212, 0.122],
    ],
    [
        [0.602, 0.061, 0.564, 0.720],
        [0.437, 0.060, 0.335, 0.705],
        [0.572, 0.068, 0.532, 0.720],
        [0.596, 0.063, 0.558, 0.716],
        [0.612, 0.052, 0.585, 0.705],
        [0.588, 0.070, 0.554, 0.705],
        [0.610, 0.058, 0.571, 0.720],
        [0.542, 0.045, 0.512, 0.705],
        [0.607, 0.059, 0.571, 0.716],
        [0.610, 0.061, 0.574, 0.720],
        [0.255, 0.077, 0.201, 0.496],
        [0.255, 0.049, 0.187, 0.099],
        [0.875, 0.061, 0.837, 0.713],
        [0.255, 0.077, 0.201, 0.118],
    ],
    [
        [0.617, 0.046, 0.562, 0.717],
        [0.454, 0.049, 0.324, 0.705],
        [0.578, 0.054, 0.523, 0.717],
        [0.603, 0.047, 0.542, 0.716],
        [0.616, 0.040, 0.578, 0.705],
        [0.596, 0.059, 0.551, 0.705],
        [0.627, 0.046, 0.563, 0.717],
        [0.557, 0.038, 0.504, 0.705],
        [0.611, 0.045, 0.558, 0.716],
        [0.627, 0.056, 0.573, 0.717],
        [0.231, 0.055, 0.168, 0.484],
        [0.231, 0.024, 0.157, 0.101],
        [0.827, 0.046, 0.773, 0.711],
        [0.231, 0.055, 0.168, 0.106],
    ],
];

// Regular UI face advances at 16, 20 and 26 pt, in 1/2048 em. This keeps
// proportional Latin letters and spaces in the same optical sizes as figures.
pub(super) const SKETCH_UI_LATIN_ADVANCES: [[u16; 53]; 3] = [
    [
        1340, 1306, 1426, 1448, 1180, 1132, 1489, 1480, 508, 1062, 1309, 1123, 1750, 1480, 1540,
        1261, 1540, 1298, 1265, 1258, 1470, 1340, 1942, 1350, 1302, 1315, 1090, 1218, 1106, 1218,
        1130, 701, 1208, 1165, 466, 465, 1072, 478, 1742, 1155, 1170, 1210, 1208, 740, 1032, 704,
        1155, 1070, 1546, 1034, 1072, 1064, 536,
    ],
    [
        1315, 1274, 1406, 1419, 1153, 1104, 1464, 1453, 481, 1035, 1275, 1096, 1723, 1453, 1515,
        1227, 1515, 1266, 1238, 1226, 1444, 1313, 1915, 1323, 1275, 1287, 1060, 1183, 1072, 1183,
        1095, 667, 1173, 1135, 440, 439, 1038, 448, 1704, 1122, 1135, 1174, 1173, 699, 998, 668,
        1122, 1035, 1511, 1001, 1039, 1023, 493,
    ],
    [
        1325, 1265, 1428, 1416, 1156, 1106, 1471, 1457, 485, 1039, 1258, 1099, 1727, 1457, 1522,
        1211, 1522, 1254, 1240, 1217, 1451, 1317, 1917, 1325, 1279, 1288, 1054, 1162, 1054, 1162,
        1077, 650, 1152, 1130, 447, 445, 1022, 444, 1674, 1107, 1115, 1153, 1152, 662, 981, 646,
        1107, 1017, 1493, 986, 1024, 988, 451,
    ],
];

pub(super) fn sketch_optical_sizes(size: f64) -> (usize, usize, f64) {
    if size < 20. {
        (0, 1, (size.clamp(16., 20.) - 16.) / 4.)
    } else {
        (1, 2, (size.min(26.) - 20.) / 6.)
    }
}

/// Advance, horizontal scale, vertical scale and horizontal ink displacement.
pub(super) fn sketch_latin_metrics(
    character: char,
    size: f64,
    weight: f32,
    face: &futureox_design_text::ShapingFace,
    id: futureox_design_text::GlyphId16,
) -> Option<(f64, f64, f64, f64)> {
    let index = match character {
        'A'..='Z' => (character as u8 - b'A') as usize,
        'a'..='z' => 26 + (character as u8 - b'a') as usize,
        ' ' => 52,
        _ => return sketch_figure_metrics(character, size, face, id),
    };
    if weight != 400. {
        return None;
    }
    let (lower, upper, blend) = sketch_optical_sizes(size);
    let a = f64::from(SKETCH_UI_LATIN_ADVANCES[lower][index]);
    let b = f64::from(SKETCH_UI_LATIN_ADVANCES[upper][index]);
    let advance = (a + blend * (b - a)) / 2048.;
    let natural = f64::from(face.glyph_hor_advance(id)?) / f64::from(face.units_per_em());
    if natural <= 0. {
        return None;
    }
    // Match the observed x-height or cap height while keeping the fallback's
    // outline and letting the shaper supply pair positioning.
    let (height, target) = if "acegmnopqrsuvwxyz".contains(character) {
        let optical_x_height = [0.5264, 0.5225, 0.5098];
        (
            face.x_height(),
            optical_x_height[lower] + blend * (optical_x_height[upper] - optical_x_height[lower]),
        )
    } else {
        (face.capital_height(), 0.7046)
    };
    let vertical = height.filter(|h| *h > 0).map_or(1., |h| {
        target * f64::from(face.units_per_em()) / f64::from(h)
    });
    Some((advance * size, advance / natural, vertical, 0.))
}

pub(super) fn sketch_figure_metrics(
    character: char,
    size: f64,
    face: &futureox_design_text::ShapingFace,
    id: futureox_design_text::GlyphId16,
) -> Option<(f64, f64, f64, f64)> {
    let index = match character {
        '0'..='9' => (character as u8 - b'0') as usize,
        ':' => 10,
        ',' => 11,
        '%' => 12,
        '.' => 13,
        _ => return None,
    };
    let (lower, upper, blend) = sketch_optical_sizes(size);
    let [advance, left, right, ascent] = std::array::from_fn(|i| {
        let a = SKETCH_UI_FIGURES[lower][index][i];
        a + blend * (SKETCH_UI_FIGURES[upper][index][i] - a)
    });
    let bounds = face.glyph_bounding_box(id)?;
    let unit = f64::from(face.units_per_em());
    let min = f64::from(bounds.x_min) / unit;
    let width = (f64::from(bounds.x_max) - f64::from(bounds.x_min)) / unit;
    let top = f64::from(bounds.y_max) / unit;
    if width <= 0. || top <= 0. {
        return None;
    }
    let scale = (right - left) / width;
    Some((
        advance * size,
        scale,
        ascent / top,
        (left - min * scale) * size,
    ))
}

pub(super) fn is_sketch_han(character: char) -> bool {
    matches!(character as u32, 0x3400..=0x9fff | 0xf900..=0xfaff | 0x20000..=0x323af)
}

pub(super) fn is_noto_sans_sc(face: &ttf_parser::Face<'_>) -> bool {
    face.names().into_iter().any(|name| {
        name.name_id == ttf_parser::name_id::POST_SCRIPT_NAME
            && name
                .to_string()
                .is_some_and(|name| name.starts_with("NotoSansSC-"))
    })
}

pub(super) fn is_pingfang_sc(face: &ttf_parser::Face<'_>) -> bool {
    face_name_value(face, &[ttf_parser::name_id::POST_SCRIPT_NAME])
        .is_some_and(|name| name.starts_with("PingFangSC-"))
}

/// Evaluate Apple's AAT `trak` horizontal tracking table at `track == 0.0`
/// (in font design units `1 / units_per_em`) so `.SFNS-Regular` matches
/// CoreText `NSFont.systemFont(ofSize:)` glyph advances at every point size.
pub(super) fn aat_zero_track_units(
    face: &futureox_design_text::ShapingFace,
    size_pt: f64,
) -> Option<f64> {
    if !size_pt.is_finite() || size_pt <= 0. {
        return None;
    }
    let table = face.raw_table(*b"trak")?;
    if table.len() < 12 {
        return None;
    }
    let u32_be = |at: usize| -> Option<u32> {
        Some(u32::from_be_bytes(
            table.get(at..at.checked_add(4)?)?.try_into().ok()?,
        ))
    };
    let i32_be = |at: usize| -> Option<i32> {
        Some(i32::from_be_bytes(
            table.get(at..at.checked_add(4)?)?.try_into().ok()?,
        ))
    };
    let i16_be = |at: usize| -> Option<i16> {
        Some(i16::from_be_bytes(
            table.get(at..at.checked_add(2)?)?.try_into().ok()?,
        ))
    };
    if u32_be(0)? != 0x0001_0000 || read_be_u16(table, 4)? != 0 {
        return None;
    }
    let horiz = usize::from(read_be_u16(table, 6)?);
    if horiz < 12 || horiz + 8 > table.len() {
        return None;
    }
    let n_tracks = usize::from(read_be_u16(table, horiz)?);
    let n_sizes = usize::from(read_be_u16(table, horiz + 2)?);
    if n_tracks == 0 || n_tracks > 64 || n_sizes == 0 || n_sizes > 64 {
        return None;
    }
    let size_off = u32_be(horiz + 4)? as usize;
    table.get(size_off..size_off.checked_add(n_sizes * 4)?)?;
    table.get(horiz + 8..(horiz + 8).checked_add(n_tracks * 8)?)?;
    let mut zero_val_off = None;
    for i in 0..n_tracks {
        let entry = horiz + 8 + i * 8;
        if i32_be(entry)? == 0 {
            zero_val_off = Some(usize::from(read_be_u16(table, entry + 6)?));
            break;
        }
    }
    let val_off = zero_val_off?;
    table.get(val_off..val_off.checked_add(n_sizes * 2)?)?;
    let mut prev_pt = f64::from(i32_be(size_off)?) / 65536.;
    let mut prev_val = f64::from(i16_be(val_off)?);
    if size_pt <= prev_pt || n_sizes == 1 {
        return Some(prev_val);
    }
    for j in 1..n_sizes {
        let cur_pt = f64::from(i32_be(size_off + j * 4)?) / 65536.;
        let cur_val = f64::from(i16_be(val_off + j * 2)?);
        if size_pt <= cur_pt {
            let span = cur_pt - prev_pt;
            if span <= 1e-9 {
                return Some(cur_val);
            }
            let t = ((size_pt - prev_pt) / span).clamp(0., 1.);
            return Some(prev_val + t * (cur_val - prev_val));
        }
        prev_pt = cur_pt;
        prev_val = cur_val;
    }
    Some(prev_val)
}

/// CoreText UI optical units-per-em and per-cluster tracking units when
/// `PingFangSC-Regular` (`1000` upem) stands in for `.PingFangUITextSC`
/// (`< 20pt`, `1028` upem) or `.PingFangUIDisplaySC` (`>= 20pt`, `1064` upem).
pub(super) fn pingfang_ui_track_units(size_pt: f64) -> (f64, f64) {
    fn interp(knots: &[(f64, f64)], x: f64) -> f64 {
        if x <= knots[0].0 {
            return knots[0].1;
        }
        for pair in knots.windows(2) {
            let (x0, y0) = pair[0];
            let (x1, y1) = pair[1];
            if x <= x1 {
                let span = x1 - x0;
                return if span <= 1e-9 {
                    y1
                } else {
                    y0 + ((x - x0) / span) * (y1 - y0)
                };
            }
        }
        knots[knots.len() - 1].1
    }
    if size_pt < 20. {
        const TEXT_KNOTS: [(f64, f64); 4] = [(12., 21.), (14., 20.), (16., 20.), (18., 19.)];
        (1028., interp(&TEXT_KNOTS, size_pt))
    } else {
        const DISPLAY_KNOTS: [(f64, f64); 7] = [
            (20., 19.),
            (22., 13.),
            (28., 13.),
            (32., 9.),
            (36., 8.),
            (40., 6.),
            (46., 5.),
        ];
        (1064., interp(&DISPLAY_KNOTS, size_pt))
    }
}
