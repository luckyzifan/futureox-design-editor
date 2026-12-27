//! Drop unused functions before wgpu parses each Windows material variant.
//! Only the built-in compositor is eligible. Keep all data declarations,
//! original function order and the exact bodies of every reachable helper.
//! Fall back to the validated full source for unfamiliar declaration shapes.
use super::take_block;
use std::collections::HashMap;

pub(super) fn paint_source(source: &str) -> Option<String> {
    retain_entries(source, &["quad", "fragment", "fragmentPlanes"])
}

pub(super) fn area_source(source: &str) -> Option<String> {
    retain_entries(source, &["areaQuad", "areaFragment", "areaPlanesFragment"])
}

fn retain_entries(source: &str, entries: &[&str]) -> Option<String> {
    if source.contains("/*") || source.contains("fn\t") {
        return None;
    }
    let mut functions = Vec::new();
    let mut names = HashMap::new();
    let mut offset = 0;
    for line in source.split_inclusive('\n') {
        let start = offset;
        offset += line.len();
        let code = line.split_once("//").map_or(line, |(code, _)| code).trim();
        if code.is_empty() {
            continue;
        }
        let Some(definition) = code
            .strip_prefix("fn ")
            .or_else(|| code.strip_prefix("@vertex fn "))
            .or_else(|| code.strip_prefix("@fragment fn "))
        else {
            if code.contains("fn ") || code.starts_with("@vertex") || code.starts_with("@fragment")
            {
                return None;
            }
            continue;
        };
        let (name, _) = definition.split_once('(')?;
        if definition.contains("fn ") || names.insert(name.trim(), functions.len()).is_some() {
            return None;
        }
        let after_open = start + line.find('{')? + 1;
        let (body, after) = take_block(&source[after_open..]).ok()?;
        functions.push((start, source.len() - after.len(), body));
    }
    let mut used = vec![false; functions.len()];
    let mut stack = Vec::new();
    for &entry in entries {
        stack.push(*names.get(entry)?);
    }
    while let Some(index) = stack.pop() {
        if std::mem::replace(&mut used[index], true) {
            continue;
        }
        // Count every identifier as a possible call, including comments and
        // local names. A false positive only retains an extra helper.
        for token in functions[index]
            .2
            .split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
        {
            if !token.is_empty()
                && let Some(&callee) = names.get(token)
                && !used[callee]
            {
                stack.push(callee);
            }
        }
    }
    let mut result = String::with_capacity(source.len());
    let mut cursor = 0;
    for ((start, end, _), keep) in functions.into_iter().zip(used) {
        if !keep {
            result.push_str(source.get(cursor..start)?);
            cursor = end;
        }
    }
    result.push_str(&source[cursor..]);
    Some(result)
}

#[cfg(test)]
#[test]
fn area_pruning_keeps_all_stages_and_rejects_unknown_layouts() {
    let mut full = crate::dx12_shader::sources().unwrap().area;
    super::compact_area(&mut full).unwrap();
    let compact = area_source(&full).unwrap();
    assert!(compact.len() < full.len());
    assert!(full.contains("fn cvDifference("));
    assert!(!compact.contains("fn cvDifference("));
    for stage in ["areaQuad", "areaFragment", "areaPlanesFragment"] {
        let signature = format!("fn {stage}(");
        assert!(compact.contains(&signature));
        assert!(area_source(&full.replace(&signature, "fn unknown(")).is_none());
    }
    assert!(area_source(&format!("/* unsupported */{full}")).is_none());
    super::tests::validate(&compact);
}
