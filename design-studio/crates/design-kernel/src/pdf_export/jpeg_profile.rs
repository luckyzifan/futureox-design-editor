/// Reassemble ordered ICC segments from JPEG APP2 markers.
pub(super) fn jpeg_icc(bytes: &[u8]) -> Result<Option<Vec<u8>>, String> {
    let mut at = 2;
    let mut parts: Vec<Option<Vec<u8>>> = Vec::new();
    while at + 4 <= bytes.len() {
        if bytes[at] != 0xFF {
            return Err("Malformed JPEG marker stream".into());
        }
        let marker = bytes[at + 1];
        if marker == 0xDA || marker == 0xD9 {
            break;
        }
        if (0xD0..=0xD7).contains(&marker) || marker == 0x01 {
            at += 2;
            continue;
        }
        if marker == 0xFF {
            at += 1;
            continue;
        }
        let length = u16::from_be_bytes([bytes[at + 2], bytes[at + 3]]) as usize;
        if length < 2 || at + 2 + length > bytes.len() {
            return Err("Truncated JPEG marker".into());
        }
        if marker == 0xE2 {
            let payload = &bytes[at + 4..at + 2 + length];
            if let Some(rest) = payload.strip_prefix(b"ICC_PROFILE\0") {
                if rest.len() < 2 {
                    return Err("Truncated JPEG ICC chunk".into());
                }
                let seq = rest[0] as usize;
                let count = rest[1] as usize;
                if count == 0 || count > 16 || seq == 0 || seq > count {
                    return Err("Invalid JPEG ICC chunk index".into());
                }
                if parts.is_empty() {
                    parts.resize(count, None);
                }
                if parts.len() != count || parts[seq - 1].is_some() {
                    return Err("Inconsistent JPEG ICC profile".into());
                }
                parts[seq - 1] = Some(rest[2..].to_vec());
            }
        }
        at += 2 + length;
    }
    if parts.is_empty() {
        return Ok(None);
    }
    if parts.iter().any(Option::is_none) {
        return Err("Incomplete JPEG ICC profile".into());
    }
    let mut profile = Vec::new();
    for part in parts.into_iter().flatten() {
        profile.extend(part);
    }
    if profile.len() < 128 || &profile[36..40] != b"acsp" || &profile[16..20] != b"RGB " {
        return Err("JPEG ICC profile is not a usable RGB profile".into());
    }
    Ok(Some(profile))
}
