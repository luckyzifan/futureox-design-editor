use super::{HashMap, MAX_CMAP_ENTRIES, MAX_CMAP_TOKENS, Obj, Parser, ToUnicodeMap};

pub(super) fn bytes_to_u32(bytes: &[u8]) -> u32 {
    let mut v = 0u32;
    for &b in bytes {
        v = (v << 8) | u32::from(b);
    }
    v
}

fn decode_utf16be(bytes: &[u8]) -> Option<String> {
    if bytes.len() < 2 || bytes.len() % 2 != 0 {
        return None;
    }
    let units = bytes
        .chunks_exact(2)
        .map(|pair| u16::from_be_bytes([pair[0], pair[1]]));
    let mut out = String::new();
    for decoded in char::decode_utf16(units) {
        let ch = decoded.ok()?;
        if ch == '\0' {
            continue;
        }
        out.push(ch);
    }
    if out.is_empty() { None } else { Some(out) }
}

fn increment_utf16be(bytes: &mut [u8]) -> bool {
    if bytes.len() < 2 || bytes.len() % 2 != 0 {
        return false;
    }
    let last = bytes.len() - 2;
    let val = u16::from_be_bytes([bytes[last], bytes[last + 1]]);
    let Some(next) = val.checked_add(1) else {
        return false;
    };
    let enc = next.to_be_bytes();
    bytes[last] = enc[0];
    bytes[last + 1] = enc[1];
    true
}

pub(super) fn parse_tounicode_cmap(data: &[u8]) -> Option<ToUnicodeMap> {
    let mut parser = Parser::new(data);
    let mut widths: Vec<u8> = Vec::new();
    let mut entries: HashMap<(u8, u32), String> = HashMap::new();
    let mut tokens_read = 0usize;
    while tokens_read < MAX_CMAP_TOKENS {
        let Ok(Some(token)) = parser.next_token() else {
            break;
        };
        tokens_read += 1;
        let Obj::Keyword(kw) = token else {
            continue;
        };
        match kw.as_str() {
            "begincodespacerange" => {
                while tokens_read < MAX_CMAP_TOKENS {
                    let Ok(Some(first)) = parser.next_token() else {
                        break;
                    };
                    tokens_read += 1;
                    if matches!(&first, Obj::Keyword(k) if k == "endcodespacerange") {
                        break;
                    }
                    let Ok(Some(second)) = parser.next_token() else {
                        break;
                    };
                    tokens_read += 1;
                    if let (Obj::Str(lo), Obj::Str(hi)) = (first, second)
                        && (1..=4).contains(&lo.len())
                        && lo.len() == hi.len()
                    {
                        let w = lo.len() as u8;
                        if !widths.contains(&w) {
                            widths.push(w);
                        }
                    }
                }
            }
            "beginbfchar" => {
                while tokens_read < MAX_CMAP_TOKENS {
                    let Ok(Some(first)) = parser.next_token() else {
                        break;
                    };
                    tokens_read += 1;
                    if matches!(&first, Obj::Keyword(k) if k == "endbfchar") {
                        break;
                    }
                    let Ok(Some(second)) = parser.next_token() else {
                        break;
                    };
                    tokens_read += 1;
                    if entries.len() >= MAX_CMAP_ENTRIES {
                        continue;
                    }
                    if let (Obj::Str(src), Obj::Str(dst)) = (first, second)
                        && (1..=4).contains(&src.len())
                        && let Some(text) = decode_utf16be(&dst)
                    {
                        entries.insert((src.len() as u8, bytes_to_u32(&src)), text);
                    }
                }
            }
            "beginbfrange" => {
                while tokens_read < MAX_CMAP_TOKENS {
                    let Ok(Some(first)) = parser.next_token() else {
                        break;
                    };
                    tokens_read += 1;
                    if matches!(&first, Obj::Keyword(k) if k == "endbfrange") {
                        break;
                    }
                    let Ok(Some(second)) = parser.next_token() else {
                        break;
                    };
                    let Ok(Some(third)) = parser.next_token() else {
                        break;
                    };
                    tokens_read += 2;
                    let (Obj::Str(lo), Obj::Str(hi)) = (first, second) else {
                        continue;
                    };
                    if !(1..=4).contains(&lo.len()) || lo.len() != hi.len() {
                        continue;
                    }
                    let start = bytes_to_u32(&lo);
                    let end = bytes_to_u32(&hi);
                    if end < start {
                        continue;
                    }
                    let width = lo.len() as u8;
                    let count = (end - start).min(MAX_CMAP_ENTRIES as u32);
                    match third {
                        Obj::Str(mut dst) => {
                            for i in 0..=count {
                                if entries.len() >= MAX_CMAP_ENTRIES {
                                    break;
                                }
                                if let Some(text) = decode_utf16be(&dst) {
                                    entries.insert((width, start + i), text);
                                }
                                if i < count && !increment_utf16be(&mut dst) {
                                    break;
                                }
                            }
                        }
                        Obj::Array(items) => {
                            for (i, item) in items.iter().enumerate() {
                                if i as u32 > count || entries.len() >= MAX_CMAP_ENTRIES {
                                    break;
                                }
                                if let Obj::Str(dst) = item
                                    && let Some(text) = decode_utf16be(dst)
                                {
                                    entries.insert((width, start + i as u32), text);
                                }
                            }
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }
    if entries.is_empty() {
        return None;
    }
    widths.sort_unstable_by(|a, b| b.cmp(a));
    Some(ToUnicodeMap { widths, entries })
}

pub(super) fn winansi_table() -> [Option<char>; 256] {
    const CP1252_80_9F: [Option<char>; 32] = [
        Some('\u{20AC}'),
        None,
        Some('\u{201A}'),
        Some('\u{0192}'),
        Some('\u{201E}'),
        Some('\u{2026}'),
        Some('\u{2020}'),
        Some('\u{2021}'),
        Some('\u{02C6}'),
        Some('\u{2030}'),
        Some('\u{0160}'),
        Some('\u{2039}'),
        Some('\u{0152}'),
        None,
        Some('\u{017D}'),
        None,
        None,
        Some('\u{2018}'),
        Some('\u{2019}'),
        Some('\u{201C}'),
        Some('\u{201D}'),
        Some('\u{2022}'),
        Some('\u{2013}'),
        Some('\u{2014}'),
        Some('\u{02DC}'),
        Some('\u{2122}'),
        Some('\u{0161}'),
        Some('\u{203A}'),
        Some('\u{0153}'),
        None,
        Some('\u{017E}'),
        Some('\u{0178}'),
    ];
    let mut table = [None; 256];
    for b in 0x20u8..=0x7E {
        table[b as usize] = Some(b as char);
    }
    for (i, ch) in CP1252_80_9F.into_iter().enumerate() {
        table[0x80 + i] = ch;
    }
    for b in 0xA0u8..=0xFF {
        table[b as usize] = Some(char::from(b));
    }
    table
}

pub(super) fn macroman_table() -> [Option<char>; 256] {
    const HIGH: [char; 128] = [
        '\u{00C4}', '\u{00C5}', '\u{00C7}', '\u{00C9}', '\u{00D1}', '\u{00D6}', '\u{00DC}',
        '\u{00E1}', '\u{00E0}', '\u{00E2}', '\u{00E4}', '\u{00E3}', '\u{00E5}', '\u{00E7}',
        '\u{00E9}', '\u{00E8}', '\u{00EA}', '\u{00EB}', '\u{00ED}', '\u{00EC}', '\u{00EE}',
        '\u{00EF}', '\u{00F1}', '\u{00F3}', '\u{00F2}', '\u{00F4}', '\u{00F6}', '\u{00F5}',
        '\u{00FA}', '\u{00F9}', '\u{00FB}', '\u{00FC}', '\u{2020}', '\u{00B0}', '\u{00A2}',
        '\u{00A3}', '\u{00A7}', '\u{2022}', '\u{00B6}', '\u{00DF}', '\u{00AE}', '\u{00A9}',
        '\u{2122}', '\u{00B4}', '\u{00A8}', '\u{2260}', '\u{00C6}', '\u{00D8}', '\u{221E}',
        '\u{00B1}', '\u{2264}', '\u{2265}', '\u{00A5}', '\u{00B5}', '\u{2202}', '\u{2211}',
        '\u{220F}', '\u{03C0}', '\u{222B}', '\u{00AA}', '\u{00BA}', '\u{03A9}', '\u{00E6}',
        '\u{00F8}', '\u{00BF}', '\u{00A1}', '\u{00AC}', '\u{221A}', '\u{0192}', '\u{2248}',
        '\u{2206}', '\u{00AB}', '\u{00BB}', '\u{2026}', '\u{00A0}', '\u{00C0}', '\u{00C3}',
        '\u{00D5}', '\u{0152}', '\u{0153}', '\u{2013}', '\u{2014}', '\u{201C}', '\u{201D}',
        '\u{2018}', '\u{2019}', '\u{00F7}', '\u{25CA}', '\u{00FF}', '\u{0178}', '\u{2044}',
        '\u{20AC}', '\u{2039}', '\u{203A}', '\u{FB01}', '\u{FB02}', '\u{2021}', '\u{00B7}',
        '\u{201A}', '\u{201E}', '\u{2030}', '\u{00C2}', '\u{00CA}', '\u{00C1}', '\u{00CB}',
        '\u{00C8}', '\u{00CD}', '\u{00CE}', '\u{00CF}', '\u{00CC}', '\u{00D3}', '\u{00D4}',
        '\u{F8FF}', '\u{00D2}', '\u{00DA}', '\u{00DB}', '\u{00D9}', '\u{0131}', '\u{02C6}',
        '\u{02DC}', '\u{00AF}', '\u{02D8}', '\u{02D9}', '\u{02DA}', '\u{00B8}', '\u{02DD}',
        '\u{02DB}', '\u{02C7}',
    ];
    let mut table = [None; 256];
    for b in 0x20u8..=0x7E {
        table[b as usize] = Some(b as char);
    }
    for (i, ch) in HIGH.into_iter().enumerate() {
        table[0x80 + i] = Some(ch);
    }
    table
}

pub(super) fn glyph_name_to_char(name: &str) -> Option<char> {
    if name.len() == 1 {
        let ch = name.chars().next()?;
        if ch.is_ascii_graphic() {
            return Some(ch);
        }
    }
    if let Some(hex) = name.strip_prefix("uni")
        && hex.len() == 4
        && let Ok(code) = u32::from_str_radix(hex, 16)
    {
        return char::from_u32(code).filter(|c| !c.is_control());
    }
    if let Some(hex) = name.strip_prefix('u')
        && (4..=6).contains(&hex.len())
        && hex.bytes().all(|b| b.is_ascii_hexdigit())
        && let Ok(code) = u32::from_str_radix(hex, 16)
    {
        return char::from_u32(code).filter(|c| !c.is_control());
    }
    match name {
        "space" | "nbspace" => Some(' '),
        "exclam" => Some('!'),
        "quotedbl" => Some('"'),
        "numbersign" => Some('#'),
        "dollar" => Some('$'),
        "percent" => Some('%'),
        "ampersand" => Some('&'),
        "quotesingle" => Some('\''),
        "parenleft" => Some('('),
        "parenright" => Some(')'),
        "asterisk" => Some('*'),
        "plus" => Some('+'),
        "comma" => Some(','),
        "hyphen" | "minus" => Some('-'),
        "period" => Some('.'),
        "slash" => Some('/'),
        "zero" => Some('0'),
        "one" => Some('1'),
        "two" => Some('2'),
        "three" => Some('3'),
        "four" => Some('4'),
        "five" => Some('5'),
        "six" => Some('6'),
        "seven" => Some('7'),
        "eight" => Some('8'),
        "nine" => Some('9'),
        "colon" => Some(':'),
        "semicolon" => Some(';'),
        "less" => Some('<'),
        "equal" => Some('='),
        "greater" => Some('>'),
        "question" => Some('?'),
        "at" => Some('@'),
        "bracketleft" => Some('['),
        "backslash" => Some('\\'),
        "bracketright" => Some(']'),
        "asciicircum" => Some('^'),
        "underscore" => Some('_'),
        "grave" => Some('`'),
        "braceleft" => Some('{'),
        "bar" => Some('|'),
        "braceright" => Some('}'),
        "asciitilde" => Some('~'),
        "bullet" => Some('\u{2022}'),
        "endash" => Some('\u{2013}'),
        "emdash" => Some('\u{2014}'),
        "quoteleft" => Some('\u{2018}'),
        "quoteright" => Some('\u{2019}'),
        "quotedblleft" => Some('\u{201C}'),
        "quotedblright" => Some('\u{201D}'),
        "ellipsis" => Some('\u{2026}'),
        "Euro" => Some('\u{20AC}'),
        "trademark" => Some('\u{2122}'),
        "copyright" => Some('\u{00A9}'),
        "registered" => Some('\u{00AE}'),
        "degree" => Some('\u{00B0}'),
        "plusminus" => Some('\u{00B1}'),
        "multiply" => Some('\u{00D7}'),
        "divide" => Some('\u{00F7}'),
        "fi" => Some('\u{FB01}'),
        "fl" => Some('\u{FB02}'),
        _ => None,
    }
}
