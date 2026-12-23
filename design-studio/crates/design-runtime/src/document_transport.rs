//! Private desktop multipart framing. Aggregate admission is independent of the
//! fixed per-frame limit; assembly owns one resource-bounded request at a time.
#[cfg(test)]
use base64::{Engine as _, engine::general_purpose::STANDARD};
#[cfg(test)]
use futureox_design_native_accel::{base64_encode, canonical_base64_decoded_len};
use futureox_design_native_accel::{
    base64_encode_append, base64_encoded_len, canonical_base64_decode_append,
};
use serde::Deserialize;
#[cfg(test)]
use serde::Serialize;
use std::io::{self, Write as _};
pub const CHUNK_BYTES: usize = 1024 * 1024;
pub fn transfer_byte_limit() -> usize {
    crate::capacity::document_byte_limit()
        .saturating_mul(2)
        .saturating_add(64 * 1024)
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ChunkRef<'a> {
    version: u8,
    #[serde(borrow)]
    id: std::borrow::Cow<'a, str>,
    total: usize,
    offset: usize,
    #[serde(borrow)]
    data: std::borrow::Cow<'a, str>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct EnvelopeRef<'a> {
    #[serde(borrow)]
    desktop_chunk: ChunkRef<'a>,
}
#[cfg(test)]
#[derive(Serialize)]
#[serde(deny_unknown_fields)]
struct Chunk {
    version: u8,
    id: String,
    total: usize,
    offset: usize,
    data: String,
}
#[cfg(test)]
#[derive(Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Envelope {
    desktop_chunk: Chunk,
}
#[derive(Default)]
pub struct Assembler {
    active: Option<(String, usize, Vec<u8>)>,
}
fn invalid() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        "Invalid desktop document transfer",
    )
}
#[cfg(test)]
pub(crate) fn is_canonical_base64(data: &str, decoded_len: usize) -> bool {
    matches!(canonical_base64_decoded_len(data.as_bytes()), Some(expected) if expected > 0 && expected == decoded_len)
}
struct CanonicalChunk<'a> {
    id: &'a str,
    total: usize,
    offset: usize,
    data: &'a [u8],
}
fn parse_canonical_usize(bytes: &[u8]) -> Option<(usize, &[u8])> {
    let (&first, rest) = bytes.split_first()?;
    if !first.is_ascii_digit() {
        return None;
    }
    let mut value = usize::from(first - b'0');
    let mut at = 0;
    while let Some(&digit) = rest.get(at).filter(|b| b.is_ascii_digit()) {
        if first == b'0' {
            return None;
        }
        value = value
            .checked_mul(10)?
            .checked_add(usize::from(digit - b'0'))?;
        at += 1;
    }
    Some((value, &rest[at..]))
}
fn parse_canonical_chunk(frame: &[u8]) -> Option<CanonicalChunk<'_>> {
    const PREFIX: &[u8] = b"{\"desktopChunk\":{\"version\":1,\"id\":\"";
    let mut end = frame.len();
    while end > 0 && matches!(frame[end - 1], b' ' | b'\n' | b'\r' | b'\t') {
        end -= 1;
    }
    let payload = frame.get(..end)?;
    let rest = payload.strip_prefix(PREFIX)?;
    let id_end = rest.iter().take(129).position(|&b| b == b'"')?;
    if id_end == 0 || id_end > 128 {
        return None;
    }
    let id_bytes = &rest[..id_end];
    // Anything needing JSON unescaping takes the general parser.
    if !id_bytes
        .iter()
        .all(|&b| (0x20..0x80).contains(&b) && b != b'\\')
    {
        return None;
    }
    let id = std::str::from_utf8(id_bytes).ok()?;
    let rest = rest[id_end + 1..].strip_prefix(b",\"total\":")?;
    let (total, rest) = parse_canonical_usize(rest)?;
    let rest = rest.strip_prefix(b",\"offset\":")?;
    let (offset, rest) = parse_canonical_usize(rest)?;
    let rest = rest.strip_prefix(b",\"data\":\"")?;
    let data_bytes = rest.strip_suffix(b"\"}}")?;
    // Valid Base64 is plain ASCII with no backslash/quote escapes. One SIMD
    // scan rejects escapes, control bytes and non-ASCII in a single pass; any
    // such frame stays on the general serde parser.
    if futureox_design_native_accel::json_plain_ascii_prefix(data_bytes) != data_bytes.len() {
        return None;
    }
    Some(CanonicalChunk {
        id,
        total,
        offset,
        data: data_bytes,
    })
}
impl Assembler {
    pub fn incomplete(&self) -> bool {
        self.active.is_some()
    }
    pub fn accept(&mut self, frame: Vec<u8>, limit: usize) -> io::Result<Option<Vec<u8>>> {
        if !frame.starts_with(b"{\"desktopChunk\":") {
            if self.active.is_some() {
                return Err(invalid());
            }
            return Ok(Some(frame));
        }
        if let Some(chunk) = parse_canonical_chunk(&frame) {
            return self.accept_fields(chunk.id, chunk.total, chunk.offset, chunk.data, limit);
        }
        let envelope: EnvelopeRef<'_> = serde_json::from_slice(&frame).map_err(|_| invalid())?;
        let c = envelope.desktop_chunk;
        if c.version != 1 {
            return Err(invalid());
        }
        self.accept_fields(c.id.as_ref(), c.total, c.offset, c.data.as_ref().as_bytes(), limit)
    }
    fn accept_fields(
        &mut self,
        id: &str,
        total: usize,
        offset: usize,
        data: &[u8],
        limit: usize,
    ) -> io::Result<Option<Vec<u8>>> {
        if id.is_empty()
            || id.len() > 128
            || total == 0
            || total > limit
            || data.len() > CHUNK_BYTES.div_ceil(3) * 4
        {
            return Err(invalid());
        }
        let b64 = data;
        if b64.len() < 4 || b64.len() % 4 != 0 {
            return Err(invalid());
        }
        let pad = if b64[b64.len() - 1] == b'=' {
            if b64[b64.len() - 2] == b'=' { 2 } else { 1 }
        } else {
            0
        };
        let decoded_len = (b64.len() / 4) * 3 - pad;
        if decoded_len == 0 || decoded_len > CHUNK_BYTES {
            return Err(invalid());
        }
        if self.active.is_none() {
            if offset != 0 {
                return Err(invalid());
            }
            self.active = Some((id.to_owned(), total, Vec::new()));
        }
        let (active_id, active_total, assembled) = self.active.as_mut().unwrap();
        if active_id != id
            || *active_total != total
            || offset != assembled.len()
            || decoded_len > total.saturating_sub(assembled.len())
        {
            if assembled.is_empty() {
                self.active = None;
            }
            return Err(invalid());
        }
        // Reserve only arriving, admitted bytes. A claimed total alone does not
        // allocate memory; allocation or decode failure leaves the old durable head intact.
        let old_len = assembled.len();
        assembled
            .try_reserve(decoded_len)
            .map_err(|_| io::Error::other("Document transfer allocation failed"))?;
        let written = match canonical_base64_decode_append(b64, assembled) {
            Some(n) if n == decoded_len => n,
            _ => {
                assembled.truncate(old_len);
                if old_len == 0 {
                    self.active = None;
                }
                return Err(invalid());
            }
        };
        debug_assert_eq!(assembled.len(), old_len + written);
        if assembled.len() != *active_total {
            return Ok(None);
        }
        Ok(self.active.take().map(|(_, _, bytes)| bytes))
    }
}
pub fn chunk_into(
    bytes: &[u8],
    offset: usize,
    id: &str,
    frame: &mut Vec<u8>,
) -> io::Result<()> {
    if offset >= bytes.len() || id.is_empty() || id.len() > 128 {
        return Err(invalid());
    }
    let end = offset.saturating_add(CHUNK_BYTES).min(bytes.len());
    let data = &bytes[offset..end];
    let encoded = base64_encoded_len(data.len()).ok_or_else(invalid)?;
    // Worst-case envelope: 107 fixed bytes (keys, two 20-digit counters and the
    // closing quotes), plus a JSON-escaped id at up to 6 bytes per input byte.
    // The previous 96 + 8 reserve was shorter than a UUID id's envelope, so the
    // frame reallocated to twice the base64 payload before encoding into it.
    let capacity = 107usize
        .saturating_add(6usize.saturating_mul(id.len()))
        .saturating_add(encoded);
    frame.clear();
    if frame.capacity() < capacity {
        frame.reserve(capacity);
    }
    frame.extend_from_slice(b"{\"desktopChunk\":{\"version\":1,\"id\":");
    serde_json::to_writer(&mut *frame, id)?;
    write!(
        &mut *frame,
        ",\"total\":{},\"offset\":{},\"data\":\"",
        bytes.len(),
        offset
    )?;
    let start = frame.len();
    let written = base64_encode_append(data, frame).ok_or_else(invalid)?;
    debug_assert_eq!(frame.len(), start + written);
    debug_assert_eq!(written, encoded);
    frame.extend_from_slice(b"\"}}\n");
    Ok(())
}

pub fn chunk(bytes: &[u8], offset: usize, id: &str) -> io::Result<Vec<u8>> {
    let mut frame = Vec::new();
    chunk_into(bytes, offset, id, &mut frame)?;
    Ok(frame)
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn chunk_bytes_match_envelope_serialization_for_special_ids_and_lengths() {
        for id in ["a", "quote\"slash\\tab\t", "emoji😀/"] {
            for len in [1usize, 2, 3, CHUNK_BYTES + 2] {
                let bytes = vec![0xa5; len];
                for offset in [0usize, len - 1] {
                    let end = offset.saturating_add(CHUNK_BYTES).min(len);
                    let actual = chunk(&bytes, offset, id).unwrap();
                    let mut expected = serde_json::to_vec(&Envelope {
                        desktop_chunk: Chunk {
                            version: 1,
                            id: id.into(),
                            total: bytes.len(),
                            offset,
                            data: base64_encode(&bytes[offset..end]),
                        },
                    })
                    .unwrap();
                    expected.push(b'\n');
                    assert_eq!(actual, expected, "id={id:?} len={len} offset={offset}");
                }
            }
        }
    }

    #[test]
    fn malformed_sequences_and_limits_never_complete() {
        let bytes = vec![b'x'; CHUNK_BYTES + 17];
        for mode in ["duplicate", "interleave", "changed-total", "overflow"] {
            let mut a = Assembler::default();
            assert!(
                a.accept(chunk(&bytes, 0, "one").unwrap(), bytes.len())
                    .unwrap()
                    .is_none()
            );
            let next = match mode {
                "duplicate" => chunk(&bytes, 0, "one").unwrap(),
                "interleave" => chunk(&bytes, CHUNK_BYTES, "two").unwrap(),
                _ => {
                    let mut value: serde_json::Value =
                        serde_json::from_slice(&chunk(&bytes, CHUNK_BYTES, "one").unwrap())
                            .unwrap();
                    value["desktopChunk"][if mode == "overflow" {
                        "offset"
                    } else {
                        "total"
                    }] = serde_json::json!(usize::MAX);
                    serde_json::to_vec(&value).unwrap()
                }
            };
            assert!(a.accept(next, bytes.len()).is_err(), "{mode}");
        }
        let mut a = Assembler::default();
        assert!(
            a.accept(chunk(&bytes, 0, "one").unwrap(), bytes.len())
                .unwrap()
                .is_none()
        );
        assert!(a.accept(b"{\"id\":1}".to_vec(), bytes.len()).is_err());
    }
    #[test]
    fn chunk_matches_reference_json_byte_for_byte() {
        let data: Vec<u8> = (0..CHUNK_BYTES + 17).map(|i| (i * 131 + 7) as u8).collect();
        for id in [
            "a",
            "01234567-89ab-cdef-0123-456789abcdef",
            "quote\" backslash\\ slash/ snow雪 newline\n\ttab",
            "control\u{1}end",
        ] {
            for (len, offset) in [
                (1usize, 0usize),
                (2, 0),
                (3, 0),
                (4, 0),
                (17, 0),
                (33, 5),
                (CHUNK_BYTES, 0),
                (CHUNK_BYTES + 1, 0),
                (CHUNK_BYTES + 17, CHUNK_BYTES),
                (CHUNK_BYTES + 17, CHUNK_BYTES + 16),
            ] {
                let end = offset.saturating_add(CHUNK_BYTES).min(len);
                let mut expected = serde_json::to_vec(&Envelope {
                    desktop_chunk: Chunk {
                        version: 1,
                        id: id.into(),
                        total: len,
                        offset,
                        data: STANDARD.encode(&data[offset..end]),
                    },
                })
                .unwrap();
                expected.push(b'\n');
                assert_eq!(
                    chunk(&data[..len], offset, id).unwrap(),
                    expected,
                    "id={id:?} len={len} offset={offset}"
                );
            }
        }
    }
    #[test]
    fn escaped_chunks_and_trailing_whitespace_keep_general_parser_semantics() {
        let escaped = br#"{"desktopChunk":{"version":1,"id":"\u0061","total":5,"offset":0,"data":"\u0061GVsbG8="}}"#;
        let mut reader = Assembler::default();
        assert_eq!(
            reader.accept(escaped.to_vec(), 5).unwrap(),
            Some(b"hello".to_vec())
        );
        let padded =
            b"{\"desktopChunk\":{\"version\":1,\"id\":\"a\",\"total\":5,\"offset\":0,\"data\":\"aGVsbG8=\"}} \t\n";
        assert_eq!(
            reader.accept(padded.to_vec(), 5).unwrap(),
            Some(b"hello".to_vec())
        );
        // An escaped byte that decodes to a non-canonical Base64 string must
        // still be rejected on the general parser path.
        let noncanonical =
            br#"{"desktopChunk":{"version":1,"id":"a","total":1,"offset":0,"data":"\u0041B=="}}"#;
        assert!(
            Assembler::default()
                .accept(noncanonical.to_vec(), 5)
                .is_err()
        );
    }
    #[test]
    fn chunks_roundtrip_and_reject_out_of_order() {
        let bytes = vec![b'x'; CHUNK_BYTES + 17];
        let mut a = Assembler::default();
        assert!(
            a.accept(chunk(&bytes, 0, "one").unwrap(), bytes.len())
                .unwrap()
                .is_none()
        );
        assert_eq!(
            a.accept(chunk(&bytes, CHUNK_BYTES, "one").unwrap(), bytes.len())
                .unwrap(),
            Some(bytes.clone())
        );
        assert!(
            a.accept(chunk(&bytes, 1, "one").unwrap(), bytes.len())
                .is_err()
        );
        let mut a = Assembler::default();
        assert!(
            a.accept(chunk(&bytes, 0, "one").unwrap(), bytes.len() - 1)
                .is_err()
        );
        assert!(!a.incomplete());
    }
    #[test]
    fn canonical_base64_matches_standard_reencode_across_all_trailing_bits_and_bytes() {
        const ALPHABET: &[u8; 64] =
            b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let reference = |s: &str| -> Option<usize> {
            let decoded = STANDARD.decode(s).ok()?;
            if decoded.is_empty() || STANDARD.encode(&decoded) != s {
                return None;
            }
            Some(decoded.len())
        };

        let mut valid_two_pad = 0usize;
        for &c0 in ALPHABET {
            for &c1 in ALPHABET {
                let candidate = String::from_utf8(vec![c0, c1, b'=', b'=']).unwrap();
                let expected = reference(&candidate);
                if expected.is_some() {
                    valid_two_pad += 1;
                }
                assert_eq!(
                    canonical_base64_decoded_len(candidate.as_bytes()),
                    expected,
                    "{candidate}"
                );
                assert_eq!(is_canonical_base64(&candidate, 1), expected == Some(1));
                assert!(!is_canonical_base64(&candidate, 2));
            }
        }
        assert_eq!(valid_two_pad, 256);

        let mut valid_one_pad = 0usize;
        for &c1 in ALPHABET {
            for &c2 in ALPHABET {
                let candidate = String::from_utf8(vec![b'A', c1, c2, b'=']).unwrap();
                let expected = reference(&candidate);
                if expected.is_some() {
                    valid_one_pad += 1;
                }
                assert_eq!(
                    canonical_base64_decoded_len(candidate.as_bytes()),
                    expected,
                    "{candidate}"
                );
                assert_eq!(is_canonical_base64(&candidate, 2), expected == Some(2));
                assert!(!is_canonical_base64(&candidate, 1));
            }
        }
        assert_eq!(valid_one_pad, 1024);

        for b in 0u8..=255 {
            for candidate in [
                [b, b'A', b'A', b'A'],
                [b'A', b, b'A', b'A'],
                [b'A', b'A', b, b'A'],
                [b'A', b'A', b'A', b],
                [b, b'A', b'=', b'='],
                [b'A', b, b'=', b'='],
                [b'A', b'A', b, b'='],
            ] {
                let expected = std::str::from_utf8(&candidate).ok().and_then(&reference);
                assert_eq!(canonical_base64_decoded_len(&candidate), expected);
            }
        }

        for invalid in [
            "", "A", "AA", "AAA", "AAAAA", "====", "A===", "AA=A", "=AAA", "AA-A", "AA_A", "AAAA\n",
        ] {
            assert_eq!(canonical_base64_decoded_len(invalid.as_bytes()), None);
        }

        // 349526 unpadded 4-char blocks fit the wire string cap but decode to CHUNK_BYTES + 2.
        let over_chunk = serde_json::to_vec(&Envelope {
            desktop_chunk: Chunk {
                version: 1,
                id: "over".into(),
                total: CHUNK_BYTES + 2,
                offset: 0,
                data: "AAAA".repeat(CHUNK_BYTES.div_ceil(3)),
            },
        })
        .unwrap();
        let mut a = Assembler::default();
        assert!(a.accept(over_chunk, CHUNK_BYTES * 2).is_err());
        assert!(!a.incomplete());
    }

    #[test]
    fn malformed_native_blocks_never_extend_the_accepted_prefix() {
        let mut reader = Assembler::default();
        let good = vec![0xa5; CHUNK_BYTES + 48];
        assert!(
            reader
                .accept(chunk(&good, 0, "a").unwrap(), good.len())
                .unwrap()
                .is_none()
        );
        for invalid in [
            "AB==", "YR==", "AAB=", "AA-A", "AA_A", "====", "A===", "AAAA\n",
        ] {
            // Also exercise the vectorized path, including the tail after a full SIMD word.
            for prefix in ["", "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"] {
                let wire = serde_json::to_vec(&Envelope {
                    desktop_chunk: Chunk {
                        version: 1,
                        id: "a".to_owned(),
                        total: good.len(),
                        offset: CHUNK_BYTES,
                        data: format!("{prefix}{invalid}"),
                    },
                })
                .unwrap();
                assert!(reader.accept(wire, good.len()).is_err());
                assert_eq!(reader.active.as_ref().unwrap().2.len(), CHUNK_BYTES);
            }
        }
        assert!(chunk(&good, good.len() + 1, "a").is_err());
        assert_eq!(
            reader
                .accept(chunk(&good, CHUNK_BYTES, "a").unwrap(), good.len())
                .unwrap(),
            Some(good)
        );
    }
    #[test]
    fn chunk_into_matches_chunk_and_reuses_a_shared_buffer() {
        let bytes: Vec<u8> = (0..(CHUNK_BYTES + 37)).map(|i| (i * 31) as u8).collect();
        let mut reused = Vec::new();
        let mut expected = Vec::new();
        for id in ["a", "quote\"slash\\tab\t", "emoji😀/"] {
            expected.clear();
            for offset in [0usize, 3, CHUNK_BYTES] {
                let frame = chunk(&bytes, offset, id).unwrap();
                expected.extend_from_slice(&frame);
                chunk_into(&bytes, offset, id, &mut reused).unwrap();
                assert_eq!(reused, frame, "id={id:?} offset={offset}");
            }
        }
        assert_eq!(chunk_into(&bytes, bytes.len(), "a", &mut reused).unwrap_err().kind(), io::ErrorKind::InvalidData);
    }

}
