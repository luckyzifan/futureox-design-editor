//! Stack-backed numeric token for the PDF content streams. Every exported
//! number passes through here, so this doubles as the finite-value gate.
use std::fmt::{self, Display, Write as _};

/// Typical PDF tokens (`-123456.789`, colors, page sizes) fit in 40 bytes.
/// Extreme finite f64 spellings fall back to a heap `String` with the same text.
const INLINE: usize = 40;

pub(super) enum Num {
    Inline { buf: [u8; INLINE], len: u8 },
    Heap(String),
}

impl Num {
    pub(super) fn as_str(&self) -> &str {
        match self {
            Self::Inline { buf, len } => {
                std::str::from_utf8(&buf[..usize::from(*len)]).expect("ASCII decimal token")
            }
            Self::Heap(text) => text,
        }
    }
}

impl Display for Num {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

struct StackWriter<'a> {
    buf: &'a mut [u8; INLINE],
    len: usize,
}

impl fmt::Write for StackWriter<'_> {
    fn write_str(&mut self, text: &str) -> fmt::Result {
        let end = self
            .len
            .checked_add(text.len())
            .filter(|&end| end <= INLINE)
            .ok_or(fmt::Error)?;
        self.buf[self.len..end].copy_from_slice(text.as_bytes());
        self.len = end;
        Ok(())
    }
}

fn trim_len(bytes: &[u8], len: usize) -> usize {
    let mut end = len;
    while end > 0 && bytes[end - 1] == b'0' {
        end -= 1;
    }
    if end > 0 && bytes[end - 1] == b'.' {
        end -= 1;
    }
    end
}

pub(super) fn num(v: f64) -> Result<Num, String> {
    if !v.is_finite() {
        return Err("PDF export encountered a non-finite number".into());
    }
    let mut buf = [0u8; INLINE];
    let formatted = {
        let mut writer = StackWriter {
            buf: &mut buf,
            len: 0,
        };
        write!(&mut writer, "{v:.4}").map(|()| writer.len)
    };
    if let Ok(written) = formatted {
        let mut len = trim_len(&buf, written);
        if len == 2 && &buf[..2] == b"-0" {
            buf[0] = b'0';
            len = 1;
        }
        return Ok(Num::Inline {
            buf,
            len: len as u8,
        });
    }
    let mut token = format!("{v:.4}");
    let len = trim_len(token.as_bytes(), token.len());
    if len == 2 && &token.as_bytes()[..2] == b"-0" {
        token.replace_range(.., "0");
    } else {
        token.truncate(len);
    }
    Ok(Num::Heap(token))
}

/// Join finite numeric tokens with single spaces without per-token `String`s.
pub(super) fn join_nums(values: &[f64]) -> Result<String, String> {
    let mut out = String::with_capacity(values.len() * 8);
    for (index, value) in values.iter().enumerate() {
        if index > 0 {
            out.push(' ');
        }
        let _ = write!(out, "{}", num(*value)?);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn legacy(v: f64) -> Result<String, String> {
        if !v.is_finite() {
            return Err("PDF export encountered a non-finite number".into());
        }
        let mut token = format!("{v:.4}");
        if token.contains('.') {
            token = token.trim_end_matches('0').trim_end_matches('.').to_owned();
        }
        if token == "-0" {
            token = "0".into();
        }
        Ok(token)
    }

    #[test]
    fn inline_and_heap_tokens_match_legacy_spelling_bit_for_bit() {
        let corpus = [
            0.0,
            -0.0,
            1.0,
            -1.0,
            0.5,
            -0.5,
            0.1,
            0.12345,
            -0.12345,
            1.234449,
            1.234451,
            9.99995,
            0.00005,
            -0.00005,
            0.000049,
            9999999.99995,
            1e20,
            -1e20,
            1e100,
            -1e300,
            f64::MIN_POSITIVE,
            f64::MAX,
            12.3456789,
            612.0,
            792.0,
            0.333333333,
        ];
        for value in corpus {
            let expected = legacy(value).unwrap();
            let actual = num(value).unwrap();
            assert_eq!(actual.as_str(), expected, "value={value:?}");
            assert_eq!(actual.to_string(), expected, "value={value:?}");
        }
        assert!(num(f64::NAN).is_err());
        assert!(num(f64::INFINITY).is_err());
        assert!(num(f64::NEG_INFINITY).is_err());
    }

    #[test]
    fn joined_tokens_match_legacy_join() {
        let values = [0.0, -0.0, 0.125, -1.5, 0.33335, 42.0];
        let expected = values
            .iter()
            .map(|v| legacy(*v).unwrap())
            .collect::<Vec<_>>()
            .join(" ");
        assert_eq!(join_nums(&values).unwrap(), expected);
        assert!(join_nums(&[1.0, f64::NAN]).is_err());
    }
}
