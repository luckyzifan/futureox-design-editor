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

#[cfg(test)]
mod tests {
    use super::SseLineParser;
    #[test]
    fn sse_parser_handles_fragmented_utf8_and_multiline_events() {
        let mut parser = SseLineParser::default();
        let raw =
            "event: delta\ndata: {\"text\":\"你好\"}\n\ndata: {\"text\":\"世界\"}\n\n".as_bytes();
        let mut out = Vec::new();
        for chunk in raw.chunks(5) {
            out.extend(parser.push(chunk));
        }
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].0, "delta");
        assert!(out[0].1.contains("你好"));
        assert!(out[1].1.contains("世界"));
    }

    #[test]
    fn sse_parser_chunk_boundaries_keep_line_and_event_semantics() {
        let raw = concat!(
            "event: delta\r\n",
            "data: {\"text\":\"你好🙂\"}\r\n",
            "\r\n",
            "data: first half\n",
            "data: second half\n",
            "\n",
            ": comment line\n",
            "event: done\n",
            "data: [DONE]\n",
            "\n"
        );
        let reference = vec![
            ("delta".to_string(), "{\"text\":\"你好🙂\"}".to_string()),
            (String::new(), "first half\nsecond half".to_string()),
            ("done".to_string(), "[DONE]".to_string()),
        ];
        let mut whole = SseLineParser::default();
        assert_eq!(whole.push(raw.as_bytes()), reference);
        // Every split point must produce the same events, including splits that
        // land inside a CRLF pair or inside a multi-byte character.
        for size in 1..=raw.len() {
            let mut parser = SseLineParser::default();
            let mut out = Vec::new();
            for chunk in raw.as_bytes().chunks(size) {
                out.extend(parser.push(chunk));
            }
            assert_eq!(out, reference, "chunk size {size}");
        }
    }

    #[test]
    fn sse_parser_keeps_partial_lines_across_many_chunks() {
        let mut parser = SseLineParser::default();
        let mut raw = String::new();
        for i in 0..2000 {
            raw.push_str(&format!("data: line-{i}\n"));
        }
        raw.push_str("\n");
        let mut out = Vec::new();
        assert!(parser.push(&raw.as_bytes()[..4]).is_empty());
        assert_eq!(
            parser.scanned, 4,
            "the unfinished prefix has already been scanned"
        );
        raw.drain(..4);
        // Feed a partial line first, then the remainder in small chunks; the
        // parser must not rescan or lose buffered bytes between pushes.
        for chunk in raw.as_bytes().chunks(97) {
            out.extend(parser.push(chunk));
        }
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].1.lines().count(), 2000);
        assert_eq!(out[0].1.lines().next(), Some("line-0"));
        assert_eq!(out[0].1.lines().last(), Some("line-1999"));
        assert!(parser.bytes.is_empty());
        assert_eq!(parser.scanned, 0);
    }
}
