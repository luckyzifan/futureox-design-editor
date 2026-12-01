//! Private desktop multipart framing. Aggregate admission is independent of the
//! fixed per-frame limit; assembly owns one resource-bounded request at a time.
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use std::io;
pub const CHUNK_BYTES: usize = 1024 * 1024;
pub fn transfer_byte_limit() -> usize {
    crate::document_byte_limit()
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
#[derive(Serialize)]
#[serde(deny_unknown_fields)]
struct Chunk {
    version: u8,
    id: String,
    total: usize,
    offset: usize,
    data: String,
}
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
const fn base64_sextet(byte: u8) -> u8 {
    match byte {
        b'A'..=b'Z' => byte - b'A',
        b'a'..=b'z' => byte - b'a' + 26,
        b'0'..=b'9' => byte - b'0' + 52,
        b'+' => 62,
        b'/' => 63,
        _ => 0xff,
    }
}
const BASE64_TABLE: [u8; 256] = {
    let mut table = [0xff; 256];
    let mut i = 0;
    while i < 256 {
        table[i] = base64_sextet(i as u8);
        i += 1;
    }
    table
};
pub(crate) fn canonical_base64_decoded_len(data: &[u8]) -> Option<usize> {
    let len = data.len();
    if len < 4 || !len.is_multiple_of(4) {
        return None;
    }
    let pad = if data[len - 1] == b'=' {
        if data[len - 2] == b'=' { 2 } else { 1 }
    } else {
        0
    };
    let body_end = len - pad;
    for &b in &data[..body_end] {
        if BASE64_TABLE[b as usize] == 0xff {
            return None;
        }
    }
    if pad == 1 && (BASE64_TABLE[data[len - 2] as usize] & 0b11) != 0 {
        return None;
    }
    if pad == 2 && (BASE64_TABLE[data[len - 3] as usize] & 0b1111) != 0 {
        return None;
    }
    Some((len / 4) * 3 - pad)
}
#[cfg(test)]
pub(crate) fn is_canonical_base64(data: &str, decoded_len: usize) -> bool {
    matches!(canonical_base64_decoded_len(data.as_bytes()), Some(expected) if expected > 0 && expected == decoded_len)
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
        let envelope: EnvelopeRef<'_> = serde_json::from_slice(&frame).map_err(|_| invalid())?;
        let c = envelope.desktop_chunk;
        if c.version != 1
            || c.id.is_empty()
            || c.id.len() > 128
            || c.total == 0
            || c.total > limit
            || c.data.len() > CHUNK_BYTES.div_ceil(3) * 4
        {
            return Err(invalid());
        }
        let decoded_len = canonical_base64_decoded_len(c.data.as_bytes()).ok_or_else(invalid)?;
        if decoded_len == 0 || decoded_len > CHUNK_BYTES {
            return Err(invalid());
        }
        if self.active.is_none() {
            if c.offset != 0 {
                return Err(invalid());
            }
            self.active = Some((c.id.clone().into_owned(), c.total, Vec::new()));
        }
        let (id, total, assembled) = self.active.as_mut().unwrap();
        if id != c.id.as_ref()
            || *total != c.total
            || c.offset != assembled.len()
            || decoded_len > total.saturating_sub(assembled.len())
        {
            return Err(invalid());
        }
        // Reserve only arriving, admitted bytes. A claimed total alone does not
        // allocate memory; allocation failure leaves the old durable head intact.
        let max_estimate = (c.data.len() / 4) * 3;
        let old_len = assembled.len();
        assembled
            .try_reserve(max_estimate)
            .map_err(|_| io::Error::other("Document transfer allocation failed"))?;
        assembled.resize(old_len + max_estimate, 0);
        let written = match STANDARD.decode_slice(c.data.as_bytes(), &mut assembled[old_len..]) {
            Ok(n) if n == decoded_len => n,
            _ => {
                assembled.truncate(old_len);
                return Err(invalid());
            }
        };
        assembled.truncate(old_len + written);
        if assembled.len() != *total {
            return Ok(None);
        }
        Ok(self.active.take().map(|(_, _, bytes)| bytes))
    }
}
pub fn chunk(bytes: &[u8], offset: usize, id: &str) -> io::Result<Vec<u8>> {
    let end = offset.saturating_add(CHUNK_BYTES).min(bytes.len());
    let mut frame = serde_json::to_vec(&Envelope {
        desktop_chunk: Chunk {
            version: 1,
            id: id.into(),
            total: bytes.len(),
            offset,
            data: STANDARD.encode(&bytes[offset..end]),
        },
    })?;
    frame.push(b'\n');
    Ok(frame)
}
#[cfg(test)]
mod tests {
    use super::*;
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
}
