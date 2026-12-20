/// Top-level document `id` from a serialized document, read without
/// materializing nodes. Tracks container depth and string escapes so nested
/// `"id"` keys (reviews, design system records) never answer for the document.
/// Returns `None` when no plain top-level string id is present.
pub(super) fn document_json_id(json: &str) -> Option<&str> {
    let bytes = json.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    if bytes.get(i) != Some(&b'{') {
        return None;
    }
    i += 1;
    let mut depth = 1usize;
    let mut expect_key = true;
    while i < bytes.len() {
        match bytes[i] {
            b'"' => {
                let start = i + 1;
                let mut end = start;
                let mut escaped = false;
                while end < bytes.len() {
                    if escaped {
                        escaped = false;
                    } else if bytes[end] == b'\\' {
                        escaped = true;
                    } else if bytes[end] == b'"' {
                        break;
                    }
                    end += 1;
                }
                if end >= bytes.len() {
                    return None;
                }
                let mut after = end + 1;
                while after < bytes.len() && bytes[after].is_ascii_whitespace() {
                    after += 1;
                }
                if depth == 1
                    && expect_key
                    && &json[start..end] == "id"
                    && bytes.get(after) == Some(&b':')
                {
                    let mut value = after + 1;
                    while value < bytes.len() && bytes[value].is_ascii_whitespace() {
                        value += 1;
                    }
                    if bytes.get(value) != Some(&b'"') {
                        return None;
                    }
                    let value_start = value + 1;
                    let mut value_end = value_start;
                    let mut value_escaped = false;
                    while value_end < bytes.len() {
                        if value_escaped {
                            value_escaped = false;
                        } else if bytes[value_end] == b'\\' {
                            value_escaped = true;
                        } else if bytes[value_end] == b'"' {
                            return Some(&json[value_start..value_end]);
                        }
                        value_end += 1;
                    }
                    return None;
                }
                if depth == 1 {
                    expect_key = !expect_key;
                }
                i = end + 1;
            }
            b'{' | b'[' => {
                if depth == 1 {
                    expect_key = false;
                }
                depth += 1;
                i += 1;
            }
            b'}' | b']' => {
                depth = depth.checked_sub(1)?;
                if depth == 0 {
                    return None;
                }
                i += 1;
            }
            b',' => {
                if depth == 1 {
                    expect_key = true;
                }
                i += 1;
            }
            _ => i += 1,
        }
    }
    None
}
