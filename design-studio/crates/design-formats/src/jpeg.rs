//! RGB preparation and progressive coding, independent of the scene graph.
/// `image` 0.25 JPEG encoder RGB→YCbCr fixed point (Bt.601 full range,
/// rounding to nearest). Keep in step with `image::codecs::jpeg`; the
/// round-trip compensation below depends on the exact encoded samples.
fn jpeg_encode_ycbcr(r: u8, g: u8, b: u8) -> [i32; 3] {
    const C_YR: i32 = 19595;
    const C_YG: i32 = 38469;
    const C_YB: i32 = 7471;
    const Y_ROUNDING: i32 = (1 << 15) - 1;
    const C_UR: i32 = 11059;
    const C_UG: i32 = 21709;
    const C_UB: i32 = 32768;
    const UV_BIAS_ROUNDING: i32 = (128 * (1 << 16)) + ((1 << 15) - 1);
    const C_VR: i32 = 32768;
    const C_VG: i32 = 27439;
    const C_VB: i32 = 5329;
    let (r, g, b) = (i32::from(r), i32::from(g), i32::from(b));
    [
        (C_YR * r + C_YG * g + C_YB * b + Y_ROUNDING) >> 16,
        (-C_UR * r - C_UG * g + C_UB * b + UV_BIAS_ROUNDING) >> 16,
        (C_VR * r - C_VG * g - C_VB * b + UV_BIAS_ROUNDING) >> 16,
    ]
}

/// Standard JFIF fixed-point inverse used by libjpeg and zune-jpeg. The same
/// formulas decode the reported native Figma JPEG.
fn jpeg_decode_rgb(y: i32, cb: i32, cr: i32) -> [i32; 3] {
    let cr = cr - 128;
    let cb = cb - 128;
    let r = y + ((91881 * cr + 32768) >> 16);
    let g = y - ((22554 * cb + 46802 * cr + 32768) >> 16);
    let b = y + ((116130 * cb + 32768) >> 16);
    [r.clamp(0, 255), g.clamp(0, 255), b.clamp(0, 255)]
}

/// Quality-100 JPEG uses all-one quantization and 4:4:4 sampling, so the only
/// loss on a flat block is RGB↔YCbCr integer rounding. A bounded ±1 per-channel
/// search picks the authored RGB neighbour whose encode/decode round trip is
/// closest to the authored colour. For #7C5CD6 this yields the native Figma
/// JPEG code value (124, 92, 215) instead of the biased (123, 91, 214).
fn jpeg_roundtrip_rgb(r: u8, g: u8, b: u8) -> [u8; 3] {
    let target = [i32::from(r), i32::from(g), i32::from(b)];
    let mut best = (i32::MAX, i64::MAX);
    let mut output = [r, g, b];
    for dr in -1..=1 {
        for dg in -1..=1 {
            for db in -1..=1 {
                let candidate = [
                    (i32::from(r) + dr).clamp(0, 255) as u8,
                    (i32::from(g) + dg).clamp(0, 255) as u8,
                    (i32::from(b) + db).clamp(0, 255) as u8,
                ];
                let [y, cb, cr] = jpeg_encode_ycbcr(candidate[0], candidate[1], candidate[2]);
                let decoded = jpeg_decode_rgb(y, cb, cr);
                let error = [0, 1, 2].map(|i| (decoded[i] - target[i]).abs());
                let score = (
                    error.iter().copied().max().unwrap_or(0),
                    error.iter().map(|e| i64::from(*e) * i64::from(*e)).sum(),
                );
                if score < best {
                    best = score;
                    output = candidate;
                }
            }
        }
    }
    output
}

/// Quality-100 JPEG colour-stage compensation, applied only to flat 8×8
/// blocks. A flat block is DC-only with all-one quantization, so the decoded
/// value is exactly the encoded YCbCr and the ±1 search above removes the
/// conversion bias. Non-flat blocks keep the authored RGB: their DCT rounding
/// already dominates and pre-shifting would add error instead of removing it.
pub fn jpeg_roundtrip_flat_blocks(rgb: &mut [u8], width: u32, height: u32) -> Result<(), String> {
    const MAX_UNIQUE: usize = 1 << 20;
    let mut cache = std::collections::HashMap::<u32, [u8; 3]>::new();
    let width = width as usize;
    let height = height as usize;
    if width == 0
        || height == 0
        || width.checked_mul(height).and_then(|n| n.checked_mul(3)) != Some(rgb.len())
    {
        return Err("Invalid JPEG RGB buffer size".into());
    }
    let mut block_y = 0usize;
    while block_y < height {
        let mut block_x = 0usize;
        while block_x < width {
            let at = (block_y * width + block_x) * 3;
            let first = [rgb[at], rgb[at + 1], rgb[at + 2]];
            let x_end = (block_x + 8).min(width);
            let y_end = (block_y + 8).min(height);
            let stride = width * 3;
            let cols = x_end - block_x;
            let rows = y_end - block_y;
            let flat = futureox_design_runtime::native_accel::rgb24_block_is_flat(
                &rgb[at..],
                stride,
                rows,
                cols,
            );
            if flat {
                let key =
                    u32::from(first[0]) | u32::from(first[1]) << 8 | u32::from(first[2]) << 16;
                let value = if let Some(value) = cache.get(&key) {
                    *value
                } else {
                    let value = if cache.len() < MAX_UNIQUE {
                        jpeg_roundtrip_rgb(first[0], first[1], first[2])
                    } else {
                        first
                    };
                    if cache.len() < MAX_UNIQUE {
                        cache.insert(key, value);
                    }
                    value
                };
                futureox_design_runtime::native_accel::rgb24_fill_block(
                    &mut rgb[at..],
                    stride,
                    rows,
                    cols,
                    value,
                );
            }
            block_x += 8;
        }
        block_y += 8;
    }
    Ok(())
}

/// Pure-Rust ITU-T T.81 Progressive DCT (`SOF2`, 4:4:4, 5 spectral-selection scans)
/// JPEG encoder for RGB8 images at quality 1..=100.
pub fn encode_progressive_jpeg(
    rgb: &[u8],
    width: u32,
    height: u32,
    quality: u8,
) -> Result<Vec<u8>, String> {
    encode_progressive_jpeg_with(rgb, width, height, quality, true)
}

fn encode_progressive_jpeg_with(
    rgb: &[u8],
    width: u32,
    height: u32,
    quality: u8,
    allow_parallel: bool,
) -> Result<Vec<u8>, String> {
    if width == 0 || height == 0 || width > 65535 || height > 65535 {
        return Err("JPEG dimensions out of bounds".into());
    }
    let w = width as usize;
    let h = height as usize;
    if !(1..=100).contains(&quality) {
        return Err("JPEG quality out of range".into());
    }
    if w.checked_mul(h).and_then(|n| n.checked_mul(3)) != Some(rgb.len()) {
        return Err("Invalid RGB buffer size for progressive JPEG".into());
    }
    const ZIGZAG: [usize; 64] = [
        0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27,
        20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51,
        58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
    ];
    // Standard ITU-T T.81 Annex K luminance & chrominance quantization tables (natural order).
    const STD_LUM_QUANT: [u32; 64] = [
        16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69,
        56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81,
        104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
    ];
    const STD_CHR_QUANT: [u32; 64] = [
        17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99,
        99, 47, 66, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
        99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99,
    ];
    const DC_LUM_BITS: [u8; 16] = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
    const DC_LUM_VALS: [u8; 12] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    const DC_CHR_BITS: [u8; 16] = [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0];
    const DC_CHR_VALS: [u8; 12] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    const AC_LUM_BITS: [u8; 16] = [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 125];
    const AC_LUM_VALS: [u8; 162] = [
        0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61,
        0x07, 0x22, 0x71, 0x14, 0x32, 0x81, 0x91, 0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52,
        0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25,
        0x26, 0x27, 0x28, 0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45,
        0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64,
        0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83,
        0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99,
        0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6,
        0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3,
        0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8,
        0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa,
    ];
    const AC_CHR_BITS: [u8; 16] = [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 119];
    const AC_CHR_VALS: [u8; 162] = [
        0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61,
        0x71, 0x13, 0x22, 0x32, 0x81, 0x08, 0x14, 0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33,
        0x52, 0xf0, 0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18,
        0x19, 0x1a, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44,
        0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63,
        0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a,
        0x82, 0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97,
        0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4,
        0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca,
        0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7,
        0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, 0xf9, 0xfa,
    ];

    fn build_huffman(bits: &[u8; 16], vals: &[u8]) -> [(u16, u8); 256] {
        let mut table = [(0u16, 0u8); 256];
        let mut code = 0u32;
        let mut idx = 0usize;
        for (len_idx, &count) in bits.iter().enumerate() {
            let len = (len_idx + 1) as u8;
            for _ in 0..count {
                if idx < vals.len() {
                    table[usize::from(vals[idx])] = (code as u16, len);
                    idx += 1;
                }
                code += 1;
            }
            code <<= 1;
        }
        table
    }

    let q_scale = if quality < 50 {
        5000u32 / u32::from(quality.max(1))
    } else {
        200u32.saturating_sub(2 * u32::from(quality))
    };
    let mut lum_q = [1u8; 64];
    let mut chr_q = [1u8; 64];
    for i in 0..64 {
        lum_q[i] = ((STD_LUM_QUANT[i] * q_scale + 50) / 100).clamp(1, 255) as u8;
        chr_q[i] = ((STD_CHR_QUANT[i] * q_scale + 50) / 100).clamp(1, 255) as u8;
    }

    // Precompute 8x8 orthonormal DCT-II basis matrix and its transpose once per image.
    let mut cos_tab = [[0.0f64; 8]; 8];
    let mut cos_tab_t = [[0.0f64; 8]; 8];
    for k in 0..8 {
        let alpha = if k == 0 {
            (1.0 / 8.0f64).sqrt()
        } else {
            (2.0 / 8.0f64).sqrt()
        };
        for n in 0..8 {
            let c = alpha * ((2 * n + 1) as f64 * (k as f64) * std::f64::consts::PI / 16.0).cos();
            cos_tab[k][n] = c;
            cos_tab_t[n][k] = c;
        }
    }
    let dct_quantize = |block: &[f64; 64], q: &[u8; 64]| -> [i16; 64] {
        futureox_design_runtime::native_accel::dct8x8_quantize_zigzag_f64(
            block, &cos_tab, &cos_tab_t, q,
        )
    };

    let bx_count = w.div_ceil(8);
    let by_count = h.div_ceil(8);
    let num_blocks = bx_count * by_count;
    let mut y_blocks = vec![[0i16; 64]; num_blocks];
    let mut cb_blocks = vec![[0i16; 64]; num_blocks];
    let mut cr_blocks = vec![[0i16; 64]; num_blocks];
    let compute_block = |index: usize| -> ([i16; 64], [i16; 64], [i16; 64]) {
        let by = index / bx_count;
        let bx = index - by * bx_count;
        let mut yb = [0.0f64; 64];
        let mut cbb = [0.0f64; 64];
        let mut crb = [0.0f64; 64];
        for py in 0..8 {
            let sy = (by * 8 + py).min(h - 1);
            for px in 0..8 {
                let sx = (bx * 8 + px).min(w - 1);
                let at = (sy * w + sx) * 3;
                let [y, cb, cr] = jpeg_encode_ycbcr(rgb[at], rgb[at + 1], rgb[at + 2]);
                let slot = py * 8 + px;
                yb[slot] = f64::from(y - 128);
                cbb[slot] = f64::from(cb - 128);
                crb[slot] = f64::from(cr - 128);
            }
        }
        (
            dct_quantize(&yb, &lum_q),
            dct_quantize(&cbb, &chr_q),
            dct_quantize(&crb, &chr_q),
        )
    };
    let parallel_workers = {
        #[cfg(target_arch = "wasm32")]
        {
            let _ = allow_parallel;
            0usize
        }
        #[cfg(not(target_arch = "wasm32"))]
        {
            if allow_parallel {
                std::thread::available_parallelism()
                    .map(|n| n.get())
                    .unwrap_or(1)
                    .min(8)
            } else {
                0
            }
        }
    };
    if parallel_workers > 1 && num_blocks >= 1024 {
        #[cfg(not(target_arch = "wasm32"))]
        {
            let chunk_size = num_blocks.div_ceil(parallel_workers);
            futureox_design_runtime::worker_pool::in_place_scope(|spawner| {
                let mut start = 0usize;
                for ((y_chunk, cb_chunk), cr_chunk) in y_blocks
                    .chunks_mut(chunk_size)
                    .zip(cb_blocks.chunks_mut(chunk_size))
                    .zip(cr_blocks.chunks_mut(chunk_size))
                {
                    let compute = &compute_block;
                    spawner.spawn(move || {
                        for (offset, y) in y_chunk.iter_mut().enumerate() {
                            let (a, b, c) = compute(start + offset);
                            *y = a;
                            cb_chunk[offset] = b;
                            cr_chunk[offset] = c;
                        }
                    });
                    start += chunk_size;
                }
            });
        }
    } else {
        for (index, y) in y_blocks.iter_mut().enumerate() {
            let (a, b, c) = compute_block(index);
            *y = a;
            cb_blocks[index] = b;
            cr_blocks[index] = c;
        }
    }

    let dc_lum = build_huffman(&DC_LUM_BITS, &DC_LUM_VALS);
    let dc_chr = build_huffman(&DC_CHR_BITS, &DC_CHR_VALS);
    let ac_lum = build_huffman(&AC_LUM_BITS, &AC_LUM_VALS);
    let ac_chr = build_huffman(&AC_CHR_BITS, &AC_CHR_VALS);

    struct BitWriter<'a> {
        out: &'a mut Vec<u8>,
        buf: u32,
        bits: u8,
    }
    impl BitWriter<'_> {
        fn put_bits(&mut self, val: u16, n: u8) {
            if n == 0 {
                return;
            }
            self.buf = (self.buf << n) | (u32::from(val) & ((1u32 << n) - 1));
            self.bits += n;
            while self.bits >= 8 {
                self.bits -= 8;
                let byte = ((self.buf >> self.bits) & 0xFF) as u8;
                self.out.push(byte);
                if byte == 0xFF {
                    self.out.push(0x00);
                }
            }
        }
        fn put_value(&mut self, value: i16) -> (u8, u16) {
            if value == 0 {
                return (0, 0);
            }
            let abs = value.unsigned_abs();
            let size = (16 - abs.leading_zeros()) as u8;
            let bits = if value > 0 {
                abs
            } else {
                ((1u16 << size) - 1) - abs
            };
            (size, bits)
        }
        fn finish(mut self) {
            if self.bits > 0 {
                let pad = 8 - self.bits;
                self.put_bits((1u16 << pad) - 1, pad);
            }
        }
    }

    let mut out = Vec::with_capacity(num_blocks * 16 + 1024);
    // SOI
    out.extend_from_slice(&[0xFF, 0xD8]);
    // APP0 JFIF 1.1
    out.extend_from_slice(&[
        0xFF, 0xE0, 0x00, 0x10, b'J', b'F', b'I', b'F', 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00,
        0x01, 0x00, 0x00,
    ]);
    // DQT table 0 & 1 (zig-zag order)
    for (table_id, q) in [(0u8, &lum_q), (1u8, &chr_q)] {
        out.extend_from_slice(&[0xFF, 0xDB, 0x00, 67, table_id]);
        for &z in &ZIGZAG {
            out.push(q[z]);
        }
    }
    // SOF2 (Progressive DCT, 8-bit, 4:4:4)
    out.extend_from_slice(&[0xFF, 0xC2, 0x00, 17, 8]);
    out.extend_from_slice(&(height as u16).to_be_bytes());
    out.extend_from_slice(&(width as u16).to_be_bytes());
    out.push(3);
    out.extend_from_slice(&[1, 0x11, 0]); // Y: 1x1, Q0
    out.extend_from_slice(&[2, 0x11, 1]); // Cb: 1x1, Q1
    out.extend_from_slice(&[3, 0x11, 1]); // Cr: 1x1, Q1
    // DHT
    let write_dht = |out: &mut Vec<u8>, tc_th: u8, bits: &[u8; 16], vals: &[u8]| {
        let len = (2 + 1 + 16 + vals.len()) as u16;
        out.extend_from_slice(&[0xFF, 0xC4]);
        out.extend_from_slice(&len.to_be_bytes());
        out.push(tc_th);
        out.extend_from_slice(bits);
        out.extend_from_slice(vals);
    };
    write_dht(&mut out, 0x00, &DC_LUM_BITS, &DC_LUM_VALS);
    write_dht(&mut out, 0x01, &DC_CHR_BITS, &DC_CHR_VALS);
    write_dht(&mut out, 0x10, &AC_LUM_BITS, &AC_LUM_VALS);
    write_dht(&mut out, 0x11, &AC_CHR_BITS, &AC_CHR_VALS);

    // Scan 1: Interleaved DC for Y, Cb, Cr (Ss=0, Se=0, Ah=0, Al=0)
    out.extend_from_slice(&[
        0xFF, 0xDA, 0x00, 12, 3, // Ns=3
        1, 0x00, // Y: DC0
        2, 0x11, // Cb: DC1
        3, 0x11, // Cr: DC1
        0, 0, 0, // Ss=0, Se=0, AhAl=0
    ]);
    {
        let mut bw = BitWriter {
            out: &mut out,
            buf: 0,
            bits: 0,
        };
        let mut prev = [0i16; 3];
        for i in 0..num_blocks {
            for (c, (dc, table)) in [
                (y_blocks[i][0], &dc_lum),
                (cb_blocks[i][0], &dc_chr),
                (cr_blocks[i][0], &dc_chr),
            ]
            .into_iter()
            .enumerate()
            {
                let diff = dc - prev[c];
                prev[c] = dc;
                let (size, bits) = bw.put_value(diff);
                let (hcode, hlen) = table[usize::from(size)];
                bw.put_bits(hcode, hlen);
                bw.put_bits(bits, size);
            }
        }
        bw.finish();
    }

    // AC spectral-selection scans (Ah=0, Al=0)
    let write_ac_scan = |out: &mut Vec<u8>,
                         comp_id: u8,
                         ac_table_id: u8,
                         blocks: &[[i16; 64]],
                         table: &[(u16, u8); 256],
                         ss: u8,
                         se: u8| {
        out.extend_from_slice(&[
            0xFF,
            0xDA,
            0x00,
            8,
            1, // Ns=1
            comp_id,
            ac_table_id, // low nibble is AC table selector
            ss,
            se,
            0, // Ah=0, Al=0
        ]);
        let mut bw = BitWriter {
            out,
            buf: 0,
            bits: 0,
        };
        let (eob_code, eob_len) = table[0x00];
        let (zrl_code, zrl_len) = table[0xF0];
        for block in blocks {
            let mut run = 0u8;
            for k in usize::from(ss)..=usize::from(se) {
                let val = block[k];
                if val == 0 {
                    run += 1;
                } else {
                    while run >= 16 {
                        bw.put_bits(zrl_code, zrl_len);
                        run -= 16;
                    }
                    let (size, bits) = bw.put_value(val);
                    let sym = (run << 4) | size;
                    let (hcode, hlen) = table[usize::from(sym)];
                    bw.put_bits(hcode, hlen);
                    bw.put_bits(bits, size);
                    run = 0;
                }
            }
            if run > 0 {
                bw.put_bits(eob_code, eob_len);
            }
        }
        bw.finish();
    };
    write_ac_scan(&mut out, 1, 0x00, &y_blocks, &ac_lum, 1, 5);
    write_ac_scan(&mut out, 2, 0x01, &cb_blocks, &ac_chr, 1, 63);
    write_ac_scan(&mut out, 3, 0x01, &cr_blocks, &ac_chr, 1, 63);
    write_ac_scan(&mut out, 1, 0x00, &y_blocks, &ac_lum, 6, 63);

    // EOI
    out.extend_from_slice(&[0xFF, 0xD9]);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invalid_input_does_not_mutate_the_rgb_buffer() {
        let mut source = [4, 8, 16];
        assert!(jpeg_roundtrip_flat_blocks(&mut source, u32::MAX, u32::MAX).is_err());
        assert_eq!(source, [4, 8, 16]);
        for quality in [0, 101] {
            assert!(encode_progressive_jpeg(&source, 1, 1, quality).is_err());
        }
        assert!(encode_progressive_jpeg(&source, 2, 1, 90).is_err());
    }

    #[test]
    fn progressive_jpeg_matches_pinned_reference_bytes() {
        let (width, height) = (24u32, 16u32);
        let mut rgb = Vec::with_capacity((width * height * 3) as usize);
        for y in 0..height {
            for x in 0..width {
                rgb.push((x * 17 + y * 29) as u8);
                rgb.push((x * 7 + y * 13 + 40) as u8);
                rgb.push((x * 31 + y * 11 + 80) as u8);
            }
        }
        let output = encode_progressive_jpeg(&rgb, width, height, 85).unwrap();
        let mut hash = 0xcbf2_9ce4_8422_2325u64;
        for &byte in &output {
            hash ^= u64::from(byte);
            hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
        }
        assert_eq!((output.len(), hash), (1173usize, 0x9357_b52b_a46f_e5e7u64));
    }

    #[test]
    fn progressive_jpeg_parallel_matches_serial_bytes() {
        let (width, height) = (256u32, 256u32);
        let mut rgb = Vec::with_capacity((width * height * 3) as usize);
        let mut state = 0x9e37_79b9u32;
        for i in 0..(width * height) {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let x = i % width;
            let y = i / width;
            rgb.push(((state >> 16) as u8).wrapping_add((x * 3) as u8));
            rgb.push(((state >> 8) as u8).wrapping_add((y * 5) as u8));
            rgb.push((state as u8).wrapping_add(((x ^ y) * 7) as u8));
        }
        for quality in [25u8, 85, 100] {
            let serial = encode_progressive_jpeg_with(&rgb, width, height, quality, false)
                .expect("serial progressive JPEG");
            let parallel = encode_progressive_jpeg_with(&rgb, width, height, quality, true)
                .expect("parallel progressive JPEG");
            assert_eq!(parallel, serial, "quality {quality}");
        }
    }
}
