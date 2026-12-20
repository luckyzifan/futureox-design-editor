use serde_json::{Value, value::RawValue};

pub(super) fn json_object<const N: usize>(entries: [(&str, Value); N]) -> Value {
    let mut map = serde_json::Map::new();
    for (key, value) in entries {
        map.insert(key.to_string(), value);
    }
    Value::Object(map)
}

pub(super) fn raw_error_message(raw: &RawValue) -> Option<String> {
    serde_json::from_str::<Value>(raw.get())
        .ok()?
        .get("message")?
        .as_str()
        .map(str::to_string)
}

// ============================================================================
// Incremental UTF-8 SSE Parser
// ============================================================================

#[derive(Default)]
pub(super) struct SseLineParser {
    bytes: Vec<u8>,
    /// Offset up to which `bytes` has no line terminator left; keeps the scan
    /// linear instead of rescanning buffered bytes on every chunk.
    scanned: usize,
    event_name: String,
    data_lines: Vec<String>,
}

impl SseLineParser {
    pub(super) fn push(&mut self, chunk: &[u8]) -> Vec<(String, String)> {
        self.bytes.extend_from_slice(chunk);
        let mut events = Vec::new();
        // Consume complete lines as borrowed slices and drop them in one pass;
        // draining per line would move the whole buffer for every event.
        let mut line_start = 0;
        while let Some(pos) = self.bytes[self.scanned..].iter().position(|&b| b == b'\n') {
            let end = self.scanned + pos;
            let mut line_bytes = &self.bytes[line_start..end];
            if line_bytes.ends_with(b"\r") {
                line_bytes = &line_bytes[..line_bytes.len() - 1];
            }
            let line = String::from_utf8_lossy(line_bytes);
            if line.is_empty() {
                if !self.data_lines.is_empty() {
                    let ev = std::mem::take(&mut self.event_name);
                    let data = if self.data_lines.len() == 1 {
                        self.data_lines.pop().unwrap()
                    } else {
                        let joined = self.data_lines.join("\n");
                        self.data_lines.clear();
                        joined
                    };
                    events.push((ev, data));
                } else {
                    self.event_name.clear();
                }
            } else if let Some(rest) = line.strip_prefix("event:") {
                self.event_name = rest.trim().to_string();
            } else if let Some(rest) = line.strip_prefix("data:") {
                let value = rest.strip_prefix(' ').unwrap_or(rest);
                self.data_lines.push(value.to_string());
            }
            line_start = end + 1;
            self.scanned = line_start;
        }
        if line_start > 0 {
            self.bytes.drain(..line_start);
        }
        self.scanned = self.bytes.len();
        events
    }
}
