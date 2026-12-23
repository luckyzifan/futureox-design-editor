// Hand-written AArch64 SIMD kernel for the exact binary64 8x8 separable
// DCT-II + quantization + zigzag encoder used by the progressive JPEG path.
//
// Exactness contract (AGENTS.md Rule 2, 0 ULP / 0 byte difference):
// - Every dot product stays a strict sequence of separate `fmul.2d` +
//   `fadd.2d` instructions in ascending input order (no FMA, no reassociation).
//   The first accumulator term omits `+ 0.0`; this can only change the sign of
//   a zero intermediate (`+0.0 + (-0.0) == +0.0`), which rounds/casts to the
//   identical signed 16-bit coefficient `0`.
// - Quantization uses `fdiv.2d` (IEEE correctly rounded), `fcvtas.2d` (round
//   to nearest, ties away from zero, matching Rust `f64::round()`), saturating
//   `sqxtn`/`sqxtn2` narrowing, and signed i16 `smax`/`smin` clamp to
//   [-1023, 1023]. NaN from `fdiv`/`fcvtas` becomes 0, matching Rust's
//   saturating float-to-int cast.
// - Coefficient packing to zigzag order uses 16-byte `tbl` gathers over the
//   coefficient block split into two 64-byte tables.
//
// AAPCS64 contract: leaf function using only caller-saved GPRs x0-x15 and
// caller-saved SIMD registers v0-v7/v16-v31. Callee-saved registers (x18-x30,
// v8-v15) are never touched; the only stack use is a private 640-byte scratch
// frame (512 bytes of binary64 intermediates + 128 bytes of i16 coefficients),
// which is restored before return.

#if defined(__APPLE__)
#define FO_SYM(name) _##name
#define FO_ADRP(reg, sym) adrp reg, sym@PAGE
#define FO_ADD_LO(reg, sym) add reg, reg, sym@PAGEOFF
#else
#define FO_SYM(name) name
#define FO_ADRP(reg, sym) adrp reg, sym
#define FO_ADD_LO(reg, sym) add reg, reg, :lo12:sym
#endif

// First x/y accumulation step: initialize the 16 accumulators with products
// (skipping the scalar oracle's `+ 0.0`).
.macro DCT_PEEL ptr
    ldr d28, [x7], #8
    ldr d29, [x8], #8
    ldr d30, [x9], #8
    ldr d31, [x10], #8
    ldp q24, q25, [\ptr], #32
    fmul v0.2d, v24.2d, v28.d[0]
    fmul v4.2d, v24.2d, v29.d[0]
    fmul v16.2d, v24.2d, v30.d[0]
    fmul v20.2d, v24.2d, v31.d[0]
    fmul v1.2d, v25.2d, v28.d[0]
    fmul v5.2d, v25.2d, v29.d[0]
    fmul v17.2d, v25.2d, v30.d[0]
    fmul v21.2d, v25.2d, v31.d[0]
    ldp q24, q25, [\ptr], #32
    fmul v2.2d, v24.2d, v28.d[0]
    fmul v6.2d, v24.2d, v29.d[0]
    fmul v18.2d, v24.2d, v30.d[0]
    fmul v22.2d, v24.2d, v31.d[0]
    fmul v3.2d, v25.2d, v28.d[0]
    fmul v7.2d, v25.2d, v29.d[0]
    fmul v19.2d, v25.2d, v30.d[0]
    fmul v23.2d, v25.2d, v31.d[0]
.endm

// One x/y accumulation step: load 4 strided scalar factors (x7..x10) and two
// 2-wide cos/tmp vector pairs from `ptr`, then 16 mul + 16 add in strict order.
.macro DCT_STEP ptr
    ldr d28, [x7], #8
    ldr d29, [x8], #8
    ldr d30, [x9], #8
    ldr d31, [x10], #8
    ldp q24, q25, [\ptr], #32
    fmul v26.2d, v24.2d, v28.d[0]
    fmul v27.2d, v24.2d, v29.d[0]
    fadd v0.2d, v0.2d, v26.2d
    fadd v4.2d, v4.2d, v27.2d
    fmul v26.2d, v24.2d, v30.d[0]
    fmul v27.2d, v24.2d, v31.d[0]
    fadd v16.2d, v16.2d, v26.2d
    fadd v20.2d, v20.2d, v27.2d
    fmul v26.2d, v25.2d, v28.d[0]
    fmul v27.2d, v25.2d, v29.d[0]
    fadd v1.2d, v1.2d, v26.2d
    fadd v5.2d, v5.2d, v27.2d
    fmul v26.2d, v25.2d, v30.d[0]
    fmul v27.2d, v25.2d, v31.d[0]
    fadd v17.2d, v17.2d, v26.2d
    fadd v21.2d, v21.2d, v27.2d
    ldp q24, q25, [\ptr], #32
    fmul v26.2d, v24.2d, v28.d[0]
    fmul v27.2d, v24.2d, v29.d[0]
    fadd v2.2d, v2.2d, v26.2d
    fadd v6.2d, v6.2d, v27.2d
    fmul v26.2d, v24.2d, v30.d[0]
    fmul v27.2d, v24.2d, v31.d[0]
    fadd v18.2d, v18.2d, v26.2d
    fadd v22.2d, v22.2d, v27.2d
    fmul v26.2d, v25.2d, v28.d[0]
    fmul v27.2d, v25.2d, v29.d[0]
    fadd v3.2d, v3.2d, v26.2d
    fadd v7.2d, v7.2d, v27.2d
    fmul v26.2d, v25.2d, v30.d[0]
    fmul v27.2d, v25.2d, v31.d[0]
    fadd v19.2d, v19.2d, v26.2d
    fadd v23.2d, v23.2d, v27.2d
.endm

// Quantize one output row v: 4 f64x2 accumulators -> u8 quant widen ->
// fdiv -> fcvtas -> saturating narrow to i16 -> clamp [-1023, 1023] -> store.
.macro DCT_QUANT_ROW a0, a1, a2, a3
    ldr d24, [x14], #8
    ushll v24.8h, v24.8b, #0
    ushll v25.4s, v24.4h, #0
    ushll2 v24.4s, v24.8h, #0
    ushll v26.2d, v25.2s, #0
    ushll2 v27.2d, v25.4s, #0
    ushll v28.2d, v24.2s, #0
    ushll2 v29.2d, v24.4s, #0
    ucvtf v26.2d, v26.2d
    ucvtf v27.2d, v27.2d
    ucvtf v28.2d, v28.2d
    ucvtf v29.2d, v29.2d
    fdiv \a0\().2d, \a0\().2d, v26.2d
    fdiv \a1\().2d, \a1\().2d, v27.2d
    fdiv \a2\().2d, \a2\().2d, v28.2d
    fdiv \a3\().2d, \a3\().2d, v29.2d
    fcvtas \a0\().2d, \a0\().2d
    fcvtas \a1\().2d, \a1\().2d
    fcvtas \a2\().2d, \a2\().2d
    fcvtas \a3\().2d, \a3\().2d
    sqxtn v26.2s, \a0\().2d
    sqxtn2 v26.4s, \a1\().2d
    sqxtn v27.2s, \a2\().2d
    sqxtn2 v27.4s, \a3\().2d
    sqxtn v24.4h, v26.4s
    sqxtn2 v24.8h, v27.4s
    smax v24.8h, v24.8h, v31.8h
    smin v24.8h, v24.8h, v30.8h
    str q24, [x6], #16
.endm

// Gather 8 zigzag coefficients (16 bytes) from the two 64-byte half tables
// held in v0..v3 and v4..v7 using byte indices from the static offset table.
.macro DCT_ZZ_CHUNK
    ldr q18, [x6], #16
    sub v20.16b, v18.16b, v17.16b
    tbl v21.16b, { v0.16b, v1.16b, v2.16b, v3.16b }, v18.16b
    tbl v22.16b, { v4.16b, v5.16b, v6.16b, v7.16b }, v20.16b
    orr v19.16b, v21.16b, v22.16b
    str q19, [x4], #16
.endm

.text
.p2align 4
.globl FO_SYM(futureox_asm_aarch64_dct8x8_quantize_zigzag_f64)
#if !defined(__APPLE__)
.type FO_SYM(futureox_asm_aarch64_dct8x8_quantize_zigzag_f64), %function
#endif
FO_SYM(futureox_asm_aarch64_dct8x8_quantize_zigzag_f64):
    // x0 = block[64] (const double*), x1 = cos_tab[64] (const double*),
    // x2 = cos_tab_t[64] (const double*), x3 = quant[64] (const uint8_t*),
    // x4 = out_zz[64] (int16_t*).
    cbz x0, .Ldct_return
    cbz x1, .Ldct_return
    cbz x2, .Ldct_return
    cbz x3, .Ldct_return
    cbz x4, .Ldct_return

    sub sp, sp, #640
    // Frame: [sp + 0..511] = tmp rows (8 rows x 8 f64), [sp + 512..639] = coeffs.

    // ------------------------------------------------------------------
    // Pass 1 (horizontal): tmp[r][u] = sum_x block[r][x] * cos[u][x].
    // 4 block rows per group, vectorized over pairs of output frequencies u.
    // Accumulators: rows 0..3 -> v0..v3, v4..v7, v16..v19, v20..v23.
    // Temps: v24,v25 = cos pairs, v26,v27 = products, v28..v31 = block scalars.
    // ------------------------------------------------------------------
    mov x5, x0              // moving block group pointer (advance 256 B/group)
    mov x6, sp              // moving tmp group pointer (advance 256 B/group)
    mov x13, x2             // saved cos_tab_t base
    mov w12, #2
.Lh_group:
    mov x2, x13
    mov x7, x5
    add x8, x5, #64
    add x9, x5, #128
    add x10, x5, #192

    DCT_PEEL x2
    DCT_STEP x2
    DCT_STEP x2
    DCT_STEP x2
    DCT_STEP x2
    DCT_STEP x2
    DCT_STEP x2
    DCT_STEP x2

    stp q0, q1, [x6]
    stp q2, q3, [x6, #32]
    stp q4, q5, [x6, #64]
    stp q6, q7, [x6, #96]
    stp q16, q17, [x6, #128]
    stp q18, q19, [x6, #160]
    stp q20, q21, [x6, #192]
    stp q22, q23, [x6, #224]

    add x5, x5, #256
    add x6, x6, #256
    subs w12, w12, #1
    b.ne .Lh_group

    // ------------------------------------------------------------------
    // Pass 2 (vertical): coeff[v][u] = sum_y tmp[y][u] * cos[v][y],
    // then quantize and pack each row to i16 coefficients on the stack.
    // 4 output rows v per group, vectorized over pairs of frequencies u.
    // Accumulators: rows 0..3 -> v0..v3, v4..v7, v16..v19, v20..v23.
    // Temps: v24,v25 = tmp row pairs, v26,v27 = products, v28..v31 = cos scalars.
    // ------------------------------------------------------------------
    mov x5, x1              // moving cos_tab group base (advance 256 B/group)
    add x6, sp, #512        // moving coeffs row store pointer (advance 64 B/group)
    mov x14, x3             // moving quant row pointer (advance 8 B/row)
    mov w12, #2
.Lv_group:
    mov x7, x5
    add x8, x5, #64
    add x9, x5, #128
    add x10, x5, #192
    mov x13, sp

    DCT_PEEL x13
    DCT_STEP x13
    DCT_STEP x13
    DCT_STEP x13
    DCT_STEP x13
    DCT_STEP x13
    DCT_STEP x13
    DCT_STEP x13

    // Integer clamp bounds (i16 lanes): v30 = +1023, v31 = -1023.
    mov w0, #1023
    dup v30.8h, w0
    mov w0, #-1023
    dup v31.8h, w0

    DCT_QUANT_ROW v0, v1, v2, v3
    DCT_QUANT_ROW v4, v5, v6, v7
    DCT_QUANT_ROW v16, v17, v18, v19
    DCT_QUANT_ROW v20, v21, v22, v23

    add x5, x5, #256
    subs w12, w12, #1
    b.ne .Lv_group

    // ------------------------------------------------------------------
    // Pass 3 (zigzag): out_zz[i] = coeffs[ZIGZAG[i]] via byte `tbl`.
    // v0..v3 hold coeffs bytes 0..63 (rows v=0..3), v4..v7 hold 64..127.
    // ------------------------------------------------------------------
    add x5, sp, #512
    ldp q0, q1, [x5]
    ldp q2, q3, [x5, #32]
    ldp q4, q5, [x5, #64]
    ldp q6, q7, [x5, #96]
    FO_ADRP(x6, .Ldct_zigzag_offsets)
    FO_ADD_LO(x6, .Ldct_zigzag_offsets)
    // Low-half indices stay in 0..63 (high TBL returns 0 after 8-bit wrap
    // subtraction of 0x40); high-half indices >=64 become 0..63 for the high
    // TBL and out-of-range low TBL returns 0, so a plain ORR selects the byte.
    movi v17.16b, #0x40
    DCT_ZZ_CHUNK
    DCT_ZZ_CHUNK
    DCT_ZZ_CHUNK
    DCT_ZZ_CHUNK
    DCT_ZZ_CHUNK
    DCT_ZZ_CHUNK
    DCT_ZZ_CHUNK
    DCT_ZZ_CHUNK

    add sp, sp, #640
.Ldct_return:
    ret
#if !defined(__APPLE__)
.size FO_SYM(futureox_asm_aarch64_dct8x8_quantize_zigzag_f64), .-FO_SYM(futureox_asm_aarch64_dct8x8_quantize_zigzag_f64)
#endif

#if defined(__APPLE__)
.section __TEXT,__const
#else
.section .rodata
#endif
.p2align 4
.Ldct_zigzag_offsets:
    // For each zigzag output i: little-endian byte offsets (2*ZZ[i], 2*ZZ[i]+1)
    // into the 128-byte natural-order i16 coefficient block.
    .byte 0x00, 0x01, 0x02, 0x03, 0x10, 0x11, 0x20, 0x21, 0x12, 0x13, 0x04, 0x05, 0x06, 0x07, 0x14, 0x15
    .byte 0x22, 0x23, 0x30, 0x31, 0x40, 0x41, 0x32, 0x33, 0x24, 0x25, 0x16, 0x17, 0x08, 0x09, 0x0a, 0x0b
    .byte 0x18, 0x19, 0x26, 0x27, 0x34, 0x35, 0x42, 0x43, 0x50, 0x51, 0x60, 0x61, 0x52, 0x53, 0x44, 0x45
    .byte 0x36, 0x37, 0x28, 0x29, 0x1a, 0x1b, 0x0c, 0x0d, 0x0e, 0x0f, 0x1c, 0x1d, 0x2a, 0x2b, 0x38, 0x39
    .byte 0x46, 0x47, 0x54, 0x55, 0x62, 0x63, 0x70, 0x71, 0x72, 0x73, 0x64, 0x65, 0x56, 0x57, 0x48, 0x49
    .byte 0x3a, 0x3b, 0x2c, 0x2d, 0x1e, 0x1f, 0x2e, 0x2f, 0x3c, 0x3d, 0x4a, 0x4b, 0x58, 0x59, 0x66, 0x67
    .byte 0x74, 0x75, 0x76, 0x77, 0x68, 0x69, 0x5a, 0x5b, 0x4c, 0x4d, 0x3e, 0x3f, 0x4e, 0x4f, 0x5c, 0x5d
    .byte 0x6a, 0x6b, 0x78, 0x79, 0x7a, 0x7b, 0x6c, 0x6d, 0x5e, 0x5f, 0x6e, 0x6f, 0x7c, 0x7d, 0x7e, 0x7f

#if !defined(__APPLE__)
.section .note.GNU-stack,"",%progbits
#endif
