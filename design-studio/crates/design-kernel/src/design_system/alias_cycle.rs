use super::DesignSystem;
use serde_json::Value;
use std::collections::BTreeMap;

pub(super) fn alias_cycle(system: &DesignSystem) -> bool {
    fn visit<'a>(
        system: &'a DesignSystem,
        id: &'a str,
        colors: &mut BTreeMap<&'a str, u8>,
        depth: usize,
    ) -> bool {
        if depth > 64 {
            return true;
        }
        match colors.get(id) {
            Some(1) => return true,
            Some(2) => return false,
            _ => {}
        }
        colors.insert(id, 1);
        if let Some(variable) = system.variables.get(id) {
            for value in variable.values.values() {
                if let Some(alias) = value.get("alias").and_then(Value::as_str) {
                    if system.variables.contains_key(alias)
                        && visit(system, alias, colors, depth + 1)
                    {
                        return true;
                    }
                }
            }
            for col in system.collections.values() {
                if let Some(mode_map) = col.overrides.get(id) {
                    for value in mode_map.values() {
                        if let Some(alias) = value.get("alias").and_then(Value::as_str) {
                            if system.variables.contains_key(alias)
                                && visit(system, alias, colors, depth + 1)
                            {
                                return true;
                            }
                        }
                    }
                }
            }
        }
        colors.insert(id, 2);
        false
    }
    let mut colors = BTreeMap::new();
    system
        .variables
        .keys()
        .any(|id| visit(system, id, &mut colors, 0))
}
