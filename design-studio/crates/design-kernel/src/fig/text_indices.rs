//! Figma Desktop stores one style ID per Unicode scalar. Editor/FD and
//! Sketch attributed strings use UTF-16 offsets. Keep the grapheme-aware
//! importer and its split-axis checks in that common coordinate system.
use serde_json::Value;
use std::borrow::Cow;

pub(super) fn utf16_ids<'a>(text: &str, ids: &'a [Value]) -> Cow<'a, [Value]> {
    if ids.is_empty() || text.is_ascii() {
        return Cow::Borrowed(ids);
    }
    // Older Futureox exports have one ID per UTF-16 unit, so there are
    // more entries than scalars. Keep those, including partial surrogates,
    // for the existing range validation. A shorter native array may omit
    // the unstyled tail. Expand just its prefix, never pad a partial run.
    let (mut scalars, mut units) = (0, 0);
    for ch in text.chars().take(ids.len()) {
        scalars += 1;
        units += ch.len_utf16();
    }
    if scalars != ids.len() || units == scalars {
        return Cow::Borrowed(ids);
    }
    let mut expanded = Vec::with_capacity(units);
    for (ch, id) in text.chars().zip(ids) {
        let value = id.as_u64().map(Value::from).unwrap_or(Value::Null);
        if ch.len_utf16() == 2 {
            expanded.push(value.clone());
        }
        expanded.push(value);
    }
    Cow::Owned(expanded)
}

/// Export runs have already passed the editor's grapheme boundary checks.
pub(super) fn native_ids(text: &str, ids: &[u64]) -> Value {
    let mut offset = 0;
    Value::Array(
        text.chars()
            .map(|ch| {
                let id = ids.get(offset).copied().unwrap_or(0);
                offset += ch.len_utf16();
                Value::from(id)
            })
            .collect(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn desktop_scalar_ids_expand_without_reindexing_legacy_runs() {
        let text = "A🙂e\u{301}Z";
        for (input, output) in [
            (json!([]), json!([])),
            (json!([0, 1, 2, 2, 3]), json!([0, 1, 1, 2, 2, 3])),
            (json!([0, 1, 1, 2, 2, 3]), json!([0, 1, 1, 2, 2, 3])),
            (json!([0, 7]), json!([0, 7, 7])),
            (json!([0, 1, 0, 2, 2, 3]), json!([0, 1, 0, 2, 2, 3])),
            (json!([0, 1, 2, 0, 3]), json!([0, 1, 1, 2, 0, 3])),
        ] {
            assert_eq!(
                utf16_ids(text, input.as_array().unwrap()).as_ref(),
                output.as_array().unwrap()
            );
        }
        assert_eq!(
            native_ids(text, &[0, 1, 1, 2, 2, 3]),
            json!([0, 1, 2, 2, 3])
        );
        assert_eq!(native_ids("", &[]), json!([]));
    }
}
