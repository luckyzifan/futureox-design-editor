//! Shared I_PCM framing. The reader reconstructs the same CABAC prefixes as
//! the writer, then reads the byte-aligned sample planes.

use super::DecodedHeic;
use std::borrow::Cow;

pub const MAX_PIXELS: u64 = 16_777_216;
pub const CODING_BLOCK: u32 = 32;

/// Pure-Rust decoder for lossless HEVC I_PCM 4:4:4 HEIC stills (matching
/// `heic::encode`). Fails closed on compressed/inter-predicted HEVC
/// payloads rather than silently misinterpreting pixels.
pub fn decode_ipcm(bytes: &[u8]) -> Result<DecodedHeic, String> {
    let top = parse_iso_boxes(bytes)?;
    let ftyp = find_box(&top, b"ftyp").ok_or("HEIC file is missing ftyp box")?;
    if ftyp.len() < 8
        || !matches!(
            &ftyp[0..4],
            b"heic" | b"heif" | b"heix" | b"mif1" | b"msf1" | b"miaf"
        )
    {
        return Err("HEIC file does not declare a supported HEIF/HEIC brand".into());
    }
    let meta = find_box(&top, b"meta").ok_or("HEIC file is missing meta box")?;
    if meta.len() < 4 {
        return Err("HEIC meta box is truncated".into());
    }
    let meta_children = parse_iso_boxes(&meta[4..])?;
    let iprp = find_box(&meta_children, b"iprp").ok_or("HEIC file is missing iprp box")?;
    let iprp_children = parse_iso_boxes(iprp)?;
    let ipco = find_box(&iprp_children, b"ipco").ok_or("HEIC file is missing ipco box")?;
    let ipco_children = parse_iso_boxes(ipco)?;
    let ispe = find_box(&ipco_children, b"ispe").ok_or("HEIC file is missing ispe dimensions")?;
    if ispe.len() < 12 {
        return Err("HEIC ispe box is truncated".into());
    }
    let width = u32::from_be_bytes(ispe[4..8].try_into().unwrap());
    let height = u32::from_be_bytes(ispe[8..12].try_into().unwrap());
    if width == 0
        || height == 0
        || width > 8192
        || height > 8192
        || u64::from(width) * u64::from(height) > MAX_PIXELS
    {
        return Err("HEIC image dimensions exceed the supported 8192px / 16M pixel budget".into());
    }
    let icc = ipco_children.iter().find_map(|(kind, colr)| {
        (kind == b"colr" && colr.len() > 4 && (&colr[0..4] == b"prof" || &colr[0..4] == b"rICC"))
            .then(|| colr[4..].to_vec())
    });
    let mdat = find_box(&top, b"mdat").ok_or("HEIC file is missing mdat box")?;
    let nals = parse_length_prefixed_nals(mdat)?;
    if nals.is_empty() || nals.len() > 2 {
        return Err("HEIC decode currently supports lossless I_PCM HEIC stills; convert compressed HEVC HEIC to PNG or JPEG".into());
    }
    let padded_w = pad_block(width)?;
    let padded_h = pad_block(height)?;
    let mut rgba = vec![255u8; (width as usize) * (height as usize) * 4];
    decode_ipcm_slice(nals[0], &mut rgba, width, height, padded_w, padded_h, false)?;
    if nals.len() == 2 {
        decode_ipcm_slice(nals[1], &mut rgba, width, height, padded_w, padded_h, true)?;
    }
    Ok(DecodedHeic {
        width,
        height,
        rgba,
        icc,
    })
}

fn parse_iso_boxes(data: &[u8]) -> Result<Vec<([u8; 4], &[u8])>, String> {
    let mut boxes = Vec::new();
    let mut at = 0usize;
    while at < data.len() {
        if at + 8 > data.len() {
            return Err("HEIC ISO BMFF box header is truncated".into());
        }
        let size = u32::from_be_bytes(data[at..at + 4].try_into().unwrap()) as usize;
        let kind: [u8; 4] = data[at + 4..at + 8].try_into().unwrap();
        let (header, total) = if size == 1 {
            if at + 16 > data.len() {
                return Err("HEIC 64-bit ISO box header is truncated".into());
            }
            let ext = u64::from_be_bytes(data[at + 8..at + 16].try_into().unwrap());
            let total = usize::try_from(ext).map_err(|_| "HEIC box size overflow".to_string())?;
            (16usize, total)
        } else if size == 0 {
            (8usize, data.len() - at)
        } else {
            (8usize, size)
        };
        if total < header || at.checked_add(total).is_none_or(|end| end > data.len()) {
            return Err("HEIC ISO box size is out of bounds".into());
        }
        boxes.push((kind, &data[at + header..at + total]));
        at += total;
        if boxes.len() > 256 {
            return Err("HEIC ISO container has too many boxes".into());
        }
    }
    Ok(boxes)
}

fn find_box<'a>(boxes: &[([u8; 4], &'a [u8])], kind: &[u8; 4]) -> Option<&'a [u8]> {
    boxes
        .iter()
        .find(|(k, _)| k == kind)
        .map(|(_, payload)| *payload)
}

fn parse_length_prefixed_nals(data: &[u8]) -> Result<Vec<&[u8]>, String> {
    let mut out = Vec::new();
    let mut at = 0usize;
    while at < data.len() {
        if at + 4 > data.len() {
            return Err("HEIC NAL length prefix is truncated".into());
        }
        let len = u32::from_be_bytes(data[at..at + 4].try_into().unwrap()) as usize;
        at += 4;
        if at.checked_add(len).is_none_or(|end| end > data.len()) {
            return Err("HEIC NAL payload is truncated".into());
        }
        out.push(&data[at..at + len]);
        at += len;
        if out.len() > 8 {
            return Err("HEIC mdat contains too many NAL units".into());
        }
    }
    Ok(out)
}

fn unescape_rbsp(ebsp: &[u8]) -> Result<Cow<'_, [u8]>, String> {
    if ebsp.len() < 2 {
        return Err("HEIC NAL unit is truncated".into());
    }
    let nal_type = (ebsp[0] >> 1) & 0x3f;
    if nal_type != 19 {
        return Err("HEIC decode currently supports lossless I_PCM HEIC stills; convert compressed HEVC HEIC to PNG or JPEG".into());
    }
    let body = &ebsp[2..];
    if memchr::memmem::find(body, &[0, 0, 3]).is_none() {
        return Ok(Cow::Borrowed(body));
    }
    let mut out = Vec::with_capacity(body.len());
    let mut zeros = 0u8;
    let mut i = 0;
    while i < body.len() {
        let byte = body[i];
        if zeros == 2 && byte == 3 {
            zeros = 0;
            i += 1;
            continue;
        }
        out.push(byte);
        zeros = if byte == 0 {
            zeros.saturating_add(1).min(2)
        } else {
            0
        };
        i += 1;
    }
    Ok(Cow::Owned(out))
}

fn decode_ipcm_slice(
    nal: &[u8],
    rgba: &mut [u8],
    width: u32,
    height: u32,
    padded_w: u32,
    padded_h: u32,
    alpha: bool,
) -> Result<(), String> {
    let rbsp = unescape_rbsp(nal)?;
    let rbsp = rbsp.as_ref();
    let cols = padded_w / CODING_BLOCK;
    let rows = padded_h / CODING_BLOCK;
    let channels: &[usize] = if alpha { &[3] } else { &[1, 2, 0] };
    let block_bytes = (CODING_BLOCK as usize) * (CODING_BLOCK as usize) * channels.len();
    let unsupported = || {
        "HEIC decode currently supports lossless I_PCM HEIC stills; convert compressed HEVC HEIC to PNG or JPEG"
            .to_string()
    };

    // Replay the exact deterministic CABAC prefixes/trailers produced by `slice_rbsp`
    // and verify every header byte against `rbsp`, reading the byte-aligned CTU samples in between.
    let mut cabac = Cabac::with_capacity(64);
    cabac.bits.write_flag(true);
    cabac.bits.write_flag(true);
    cabac.bits.write_ue(0);
    cabac.bits.write_ue(2);
    cabac.bits.write_se(0);
    cabac.bits.byte_alignment();
    cabac.start();
    let mut part = Context::part_mode();
    let mut cursor = 0usize;

    let consume_expected = |cabac: &mut Cabac, cursor: &mut usize| -> Result<(), String> {
        let expected = &cabac.bits.bytes;
        if *cursor + expected.len() > rbsp.len()
            || &rbsp[*cursor..*cursor + expected.len()] != expected.as_slice()
        {
            return Err(unsupported());
        }
        *cursor += expected.len();
        cabac.bits.bytes.clear();
        Ok(())
    };

    for row in 0..rows {
        for col in 0..cols {
            let last = row + 1 == rows && col + 1 == cols;
            cabac.encode_bin(1, &mut part);
            cabac.encode_trm(true);
            cabac.pcm_align();
            consume_expected(&mut cabac, &mut cursor)?;
            if cursor + block_bytes > rbsp.len() {
                return Err(unsupported());
            }
            let origin_x = col * CODING_BLOCK;
            let origin_y = row * CODING_BLOCK;
            let mut offset = cursor;
            for &channel in channels {
                for y in 0..CODING_BLOCK {
                    let sample_y = origin_y + y;
                    if sample_y < height {
                        let row_slice = &rbsp[offset..offset + CODING_BLOCK as usize];
                        let copy_w = (width - origin_x).min(CODING_BLOCK) as usize;
                        for x in 0..copy_w {
                            let sample_x = origin_x as usize + x;
                            rgba[((sample_y as usize) * (width as usize) + sample_x) * 4
                                + channel] = row_slice[x];
                        }
                    }
                    offset += CODING_BLOCK as usize;
                }
            }
            cursor += block_bytes;
            cabac.start();
            cabac.encode_trm(last);
        }
    }
    cabac.finish();
    cabac.bits.byte_alignment();
    consume_expected(&mut cabac, &mut cursor)?;
    if cursor != rbsp.len() {
        return Err(unsupported());
    }
    Ok(())
}

pub fn pad_block(value: u32) -> Result<u32, String> {
    let padded = u64::from(value).div_ceil(u64::from(CODING_BLOCK)) * u64::from(CODING_BLOCK);
    u32::try_from(padded).map_err(|_| "HEIC dimensions overflow".to_string())
}

pub struct Context {
    state: u8,
    mps: u8,
}

impl Context {
    /// I-slice `part_mode` ctxIdx 0, initValue 184, SliceQpY 26.
    /// Equations 9-4..9-6 yield pStateIdx 0 and valMps 1.
    pub fn part_mode() -> Self {
        Self { state: 0, mps: 1 }
    }
}

pub struct Cabac {
    low: u32,
    range: u32,
    bits_left: i32,
    buffered: u32,
    buffered_count: i32,
    pub bits: BitWriter,
}

impl Cabac {
    pub fn with_capacity(bytes: usize) -> Self {
        Self {
            low: 0,
            range: 510,
            bits_left: 23,
            buffered: 0xff,
            buffered_count: 0,
            bits: BitWriter::with_capacity(bytes),
        }
    }

    pub fn start(&mut self) {
        self.low = 0;
        self.range = 510;
        self.bits_left = 23;
        self.buffered = 0xff;
        self.buffered_count = 0;
    }

    pub fn encode_bin(&mut self, bin: u32, ctx: &mut Context) {
        let q = ((self.range >> 6) & 3) as usize;
        let lps = u32::from(LPS[ctx.state as usize][q]);
        self.range -= lps;
        if bin == u32::from(ctx.mps) {
            ctx.state = MPS_NEXT[ctx.state as usize];
            if self.range < 256 {
                self.low = self.low.wrapping_shl(1);
                self.range <<= 1;
                self.bits_left -= 1;
                self.test_and_write_out();
            }
        } else {
            let shift = i32::from(RENORM[lps as usize >> 3]);
            self.low = self.low.wrapping_add(self.range).wrapping_shl(shift as u32);
            self.range = lps << shift;
            if ctx.state == 0 {
                ctx.mps = 1 - ctx.mps;
            }
            ctx.state = LPS_NEXT[ctx.state as usize];
            self.bits_left -= shift;
            self.test_and_write_out();
        }
    }

    pub fn encode_trm(&mut self, bin: bool) {
        self.range -= 2;
        if bin {
            self.low = self.low.wrapping_add(self.range).wrapping_shl(7);
            self.range = 2 << 7;
            self.bits_left -= 7;
        } else if self.range >= 256 {
            return;
        } else {
            self.low = self.low.wrapping_shl(1);
            self.range <<= 1;
            self.bits_left -= 1;
        }
        self.test_and_write_out();
    }

    pub fn pcm_align(&mut self) {
        self.finish();
        self.bits.write(1, 1);
        self.bits.align_zero();
    }

    pub fn finish(&mut self) {
        let shift = 32 - self.bits_left;
        if self.low >> shift != 0 {
            self.bits.write(self.buffered + 1, 8);
            while self.buffered_count > 1 {
                self.bits.write(0x00, 8);
                self.buffered_count -= 1;
            }
            self.low = self.low.wrapping_sub(1u32.wrapping_shl(shift as u32));
        } else {
            if self.buffered_count > 0 {
                self.bits.write(self.buffered, 8);
            }
            while self.buffered_count > 1 {
                self.bits.write(0xff, 8);
                self.buffered_count -= 1;
            }
        }
        let n = (24 - self.bits_left) as u32;
        self.bits.write(self.low >> 8, n);
    }

    fn test_and_write_out(&mut self) {
        if self.bits_left < 12 {
            self.write_out();
        }
    }

    fn write_out(&mut self) {
        let lead = self.low >> (24 - self.bits_left);
        self.bits_left += 8;
        self.low &= u32::MAX >> self.bits_left;
        if lead == 0xff {
            self.buffered_count += 1;
        } else if self.buffered_count > 0 {
            let carry = lead >> 8;
            let byte = self.buffered + carry;
            self.buffered = lead & 0xff;
            self.bits.write(byte, 8);
            let fill = (0xff + carry) & 0xff;
            while self.buffered_count > 1 {
                self.bits.write(fill, 8);
                self.buffered_count -= 1;
            }
        } else {
            self.buffered_count = 1;
            self.buffered = lead;
        }
    }
}

pub struct BitWriter {
    bytes: Vec<u8>,
    held: u8,
    held_count: u32,
}

impl BitWriter {
    pub fn with_capacity(bytes: usize) -> Self {
        Self {
            bytes: Vec::with_capacity(bytes),
            held: 0,
            held_count: 0,
        }
    }

    pub fn write(&mut self, bits: u32, n: u32) {
        assert!(n > 0 && n <= 32, "bit count {n}");
        if n < 32 {
            assert!(
                bits & (!0u32 << n) == 0,
                "value {bits:#x} does not fit in {n} bits"
            );
        }
        let num_total = n + self.held_count;
        let next_held_count = num_total % 8;
        let next_held = if next_held_count == 0 {
            0
        } else {
            ((bits << (8 - next_held_count)) & 0xff) as u8
        };
        if num_total < 8 {
            self.held |= next_held;
            self.held_count = next_held_count;
            return;
        }
        let topword = (n - next_held_count) & !7;
        let held_part = if topword >= 32 {
            0
        } else {
            u32::from(self.held) << topword
        };
        let bits_part = if next_held_count == 0 {
            bits
        } else {
            bits >> next_held_count
        };
        let write_bits = held_part | bits_part;
        let nbytes = num_total >> 3;
        if nbytes >= 4 {
            self.bytes.push((write_bits >> 24) as u8);
        }
        if nbytes >= 3 {
            self.bytes.push((write_bits >> 16) as u8);
        }
        if nbytes >= 2 {
            self.bytes.push((write_bits >> 8) as u8);
        }
        if nbytes >= 1 {
            self.bytes.push(write_bits as u8);
        }
        self.held = next_held;
        self.held_count = next_held_count;
    }

    pub fn write_flag(&mut self, value: bool) {
        self.write(u32::from(value), 1);
    }

    fn write_ue_u64(&mut self, value: u64) {
        let code = value.checked_add(1).expect("exp-golomb code overflow");
        let zeros = 63 - code.leading_zeros();
        let mut remaining_zeros = zeros;
        while remaining_zeros > 0 {
            let chunk = remaining_zeros.min(32);
            self.write(0, chunk);
            remaining_zeros -= chunk;
        }
        let width = zeros + 1;
        if width <= 32 {
            self.write(code as u32, width);
        } else {
            let high_bits = width - 32;
            self.write((code >> 32) as u32, high_bits);
            self.write(code as u32, 32);
        }
    }

    pub fn write_ue(&mut self, value: u32) {
        self.write_ue_u64(u64::from(value));
    }

    pub fn write_se(&mut self, value: i32) {
        let mapped = if value > 0 {
            u64::from(value as u32) * 2 - 1
        } else if value < 0 {
            u64::from(value.unsigned_abs()) * 2
        } else {
            0
        };
        self.write_ue_u64(mapped);
    }

    pub fn write_bytes(&mut self, data: &[u8]) {
        assert_eq!(self.held_count, 0, "byte write requires alignment");
        self.bytes.extend_from_slice(data);
    }

    fn align_zero(&mut self) {
        if self.held_count == 0 {
            return;
        }
        self.bytes.push(self.held);
        self.held = 0;
        self.held_count = 0;
    }

    pub fn byte_alignment(&mut self) {
        self.write(1, 1);
        self.align_zero();
    }

    pub fn into_bytes(self) -> Vec<u8> {
        assert_eq!(self.held_count, 0, "bitstream is not byte aligned");
        self.bytes
    }
}

const LPS: [[u8; 4]; 64] = [
    [128, 176, 208, 240],
    [128, 167, 197, 227],
    [128, 158, 187, 216],
    [123, 150, 178, 205],
    [116, 142, 169, 195],
    [111, 135, 160, 185],
    [105, 128, 152, 175],
    [100, 122, 144, 166],
    [95, 116, 137, 158],
    [90, 110, 130, 150],
    [85, 104, 123, 142],
    [81, 99, 117, 135],
    [77, 94, 111, 128],
    [73, 89, 105, 122],
    [69, 85, 100, 116],
    [66, 80, 95, 110],
    [62, 76, 90, 104],
    [59, 72, 86, 99],
    [56, 69, 81, 94],
    [53, 65, 77, 89],
    [51, 62, 73, 85],
    [48, 59, 69, 80],
    [46, 56, 66, 76],
    [43, 53, 63, 72],
    [41, 50, 59, 69],
    [39, 48, 56, 65],
    [37, 45, 54, 62],
    [35, 43, 51, 59],
    [33, 41, 48, 56],
    [32, 39, 46, 53],
    [30, 37, 43, 50],
    [29, 35, 41, 48],
    [27, 33, 39, 45],
    [26, 31, 37, 43],
    [24, 30, 35, 41],
    [23, 28, 33, 39],
    [22, 27, 32, 37],
    [21, 26, 30, 35],
    [20, 24, 29, 33],
    [19, 23, 27, 31],
    [18, 22, 26, 30],
    [17, 21, 25, 28],
    [16, 20, 23, 27],
    [15, 19, 22, 25],
    [14, 18, 21, 24],
    [14, 17, 20, 23],
    [13, 16, 19, 22],
    [12, 15, 18, 21],
    [12, 14, 17, 20],
    [11, 14, 16, 19],
    [11, 13, 15, 18],
    [10, 12, 15, 17],
    [10, 12, 14, 16],
    [9, 11, 13, 15],
    [9, 11, 12, 14],
    [8, 10, 12, 14],
    [8, 9, 11, 13],
    [7, 9, 11, 12],
    [7, 9, 10, 12],
    [7, 8, 10, 11],
    [6, 8, 9, 11],
    [6, 7, 9, 10],
    [6, 7, 8, 9],
    [2, 2, 2, 2],
];

const RENORM: [u8; 32] = [
    6, 5, 4, 4, 3, 3, 3, 3, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
];

const MPS_NEXT: [u8; 64] = [
    1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26,
    27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50,
    51, 52, 53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 62, 63,
];

const LPS_NEXT: [u8; 64] = [
    0, 0, 1, 2, 2, 4, 4, 5, 6, 7, 8, 9, 9, 11, 11, 12, 13, 13, 15, 15, 16, 16, 18, 18, 19, 19, 21,
    21, 22, 22, 23, 24, 24, 25, 26, 26, 27, 27, 28, 29, 29, 30, 30, 30, 31, 32, 32, 33, 33, 33, 34,
    34, 35, 35, 35, 36, 36, 36, 37, 37, 37, 38, 38, 63,
];

#[cfg(test)]
mod tests {
    use super::*;

    fn read_ue_from_bits(bytes: &[u8], bit_offset: usize) -> u64 {
        let bit_at = |idx: usize| -> u64 {
            let byte = bytes[idx / 8];
            u64::from((byte >> (7 - (idx % 8))) & 1)
        };
        let mut pos = bit_offset;
        let mut zeros = 0u32;
        while bit_at(pos) == 0 {
            zeros += 1;
            pos += 1;
        }
        let mut code = 0u64;
        for _ in 0..=zeros {
            code = (code << 1) | bit_at(pos);
            pos += 1;
        }
        code - 1
    }

    fn decode_se(code_num: u64) -> i64 {
        if code_num == 0 {
            0
        } else if code_num % 2 == 1 {
            ((code_num + 1) / 2) as i64
        } else {
            -((code_num / 2) as i64)
        }
    }

    #[test]
    fn bit_writer_write_se_and_write_ue_handle_extremes_without_overflow() {
        for pad in 0..8u32 {
            for value in [i32::MIN, i32::MIN + 1, -1, 0, 1, i32::MAX - 1, i32::MAX] {
                let mut writer = BitWriter::with_capacity(16);
                if pad > 0 {
                    writer.write((1u32 << pad) - 1, pad);
                }
                writer.write_se(value);
                writer.byte_alignment();
                let bytes = writer.into_bytes();
                let decoded = decode_se(read_ue_from_bits(&bytes, pad as usize));
                assert_eq!(decoded, i64::from(value), "pad={pad} value={value}");
            }
            for value in [0u32, 1, 255, u32::MAX - 1, u32::MAX] {
                let mut writer = BitWriter::with_capacity(16);
                if pad > 0 {
                    writer.write((1u32 << pad) - 1, pad);
                }
                writer.write_ue(value);
                writer.byte_alignment();
                let bytes = writer.into_bytes();
                let decoded = read_ue_from_bits(&bytes, pad as usize);
                assert_eq!(decoded, u64::from(value), "pad={pad} value={value}");
            }
        }
        let mut w_min = BitWriter::with_capacity(16);
        w_min.write_se(i32::MIN);
        w_min.byte_alignment();
        let mut w_zero = BitWriter::with_capacity(16);
        w_zero.write_se(0);
        w_zero.byte_alignment();
        assert_ne!(w_min.into_bytes(), w_zero.into_bytes());
    }

    #[test]
    fn unescape_rbsp_handles_long_zero_runs_without_u8_overflow() {
        let mut ebsp = vec![19u8 << 1, 1];
        ebsp.extend([0u8, 0, 3, 1]);
        ebsp.extend(std::iter::repeat_n(0u8, 300));
        ebsp.extend([3u8, 0xaa]);
        let rbsp = unescape_rbsp(&ebsp).expect("long zero run must not overflow");
        assert_eq!(&rbsp[..3], &[0, 0, 1]);
        assert_eq!(rbsp.len(), 3 + 300 + 1);
        assert_eq!(*rbsp.last().unwrap(), 0xaa);
    }

    #[cfg(feature = "heic-export")]
    #[test]
    fn decode_ipcm_preserves_icc_when_nclx_colr_precedes_prof_colr() {
        let mut icc = vec![0u8; 128];
        icc[16..20].copy_from_slice(b"RGB ");
        icc[36..40].copy_from_slice(b"acsp");
        icc[64..72].copy_from_slice(b"TEST-ICC");
        let rgba = [255u8, 64, 32, 255, 16, 128, 200, 180, 10, 20, 30, 255, 40, 50, 60, 255];
        let encoded = super::super::encode(&rgba, 2, 2, &icc, 1).expect("encode heic");

        // Build a valid `nclx` colr box (19 bytes: 4 len + 4 "colr" + 4 "nclx" + 7 payload)
        // and inject it right before the existing `prof` colr box inside `ipco`, updating
        // enclosing box sizes (`ipco`, `iprp`, `meta`).
        let mut nclx = Vec::new();
        nclx.extend_from_slice(&19u32.to_be_bytes());
        nclx.extend_from_slice(b"colr");
        nclx.extend_from_slice(b"nclx");
        nclx.extend_from_slice(&[0, 1, 0, 13, 0, 0, 0x80]);

        let prof_pos = encoded
            .windows(8)
            .position(|w| w == b"colrprof")
            .expect("encoded colr prof box")
            - 4;
        let mut dual = Vec::with_capacity(encoded.len() + nclx.len());
        dual.extend_from_slice(&encoded[..prof_pos]);
        dual.extend_from_slice(&nclx);
        dual.extend_from_slice(&encoded[prof_pos..]);

        // Patch sizes of enclosing `meta`, `iprp`, and `ipco` boxes by +nclx.len().
        let delta = nclx.len() as u32;
        for kind in [b"meta", b"iprp", b"ipco"] {
            let pos = dual
                .windows(4)
                .position(|w| w == kind)
                .expect("enclosing box")
                - 4;
            let old = u32::from_be_bytes(dual[pos..pos + 4].try_into().unwrap());
            dual[pos..pos + 4].copy_from_slice(&(old + delta).to_be_bytes());
        }

        let decoded = decode_ipcm(&dual).expect("decode dual colr heic");
        assert_eq!(decoded.width, 2);
        assert_eq!(decoded.height, 2);
        assert_eq!(decoded.rgba, rgba);
        assert_eq!(decoded.icc.as_deref(), Some(icc.as_slice()));
    }
}
