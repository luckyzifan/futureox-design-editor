//! Private desktop multipart framing. Aggregate admission is independent of the
//! fixed per-frame limit; assembly owns one resource-bounded request at a time.
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use std::io;
pub const CHUNK_BYTES: usize = 1024 * 1024;
pub fn transfer_byte_limit() -> usize {
    futureox_design_kernel::capacity::document_byte_limit()
        .saturating_mul(2)
        .saturating_add(64 * 1024)
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Chunk {
    version: u8,
    id: String,
    total: usize,
    offset: usize,
    data: String,
}
#[derive(Serialize, Deserialize)]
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
        let envelope: Envelope = serde_json::from_slice(&frame).map_err(|_| invalid())?;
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
        let bytes = STANDARD.decode(&c.data).map_err(|_| invalid())?;
        if bytes.len() != decoded_len {
            return Err(invalid());
        }
        if self.active.is_none() {
            if c.offset != 0 {
                return Err(invalid());
            }
            self.active = Some((c.id.clone(), c.total, Vec::new()));
        }
        let (id, total, assembled) = self.active.as_mut().unwrap();
        if id != &c.id
            || *total != c.total
            || c.offset != assembled.len()
            || bytes.len() > total.saturating_sub(assembled.len())
        {
            return Err(invalid());
        }
        // Reserve only arriving, admitted bytes. A claimed total alone does not
        // allocate memory; allocation failure leaves the old durable head intact.
        assembled
            .try_reserve(bytes.len())
            .map_err(|_| io::Error::other("Document transfer allocation failed"))?;
        assembled.extend_from_slice(&bytes);
        if assembled.len() != *total {
            return Ok(None);
        }
        Ok(self.active.take().map(|(_, _, bytes)| bytes))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn canonical_base64_matches_standard_reencode_and_rejects_noncanonical_chunks() {
        const ALPHABET: &[u8; 64] =
            b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let reference = |s: &str| -> Option<usize> {
            let decoded = STANDARD.decode(s).ok()?;
            if decoded.is_empty() || STANDARD.encode(&decoded) != s {
                return None;
            }
            Some(decoded.len())
        };
        for &c0 in ALPHABET {
            for &c1 in ALPHABET {
                let two_pad = String::from_utf8(vec![c0, c1, b'=', b'=']).unwrap();
                assert_eq!(
                    canonical_base64_decoded_len(two_pad.as_bytes()),
                    reference(&two_pad)
                );
                let one_pad = String::from_utf8(vec![b'A', c0, c1, b'=']).unwrap();
                assert_eq!(
                    canonical_base64_decoded_len(one_pad.as_bytes()),
                    reference(&one_pad)
                );
            }
        }
        for bad in ["AB==", "YR==", "AAB=", "AA-A", "AA_A", "====", "A===", "AAAA\n"] {
            let frame = serde_json::to_vec(&Envelope {
                desktop_chunk: Chunk {
                    version: 1,
                    id: "bad".into(),
                    total: 3,
                    offset: 0,
                    data: bad.into(),
                },
            })
            .unwrap();
            let mut assembler = Assembler::default();
            assert!(assembler.accept(frame, 16).is_err(), "{bad}");
            assert!(!assembler.incomplete());
        }
    }
}
