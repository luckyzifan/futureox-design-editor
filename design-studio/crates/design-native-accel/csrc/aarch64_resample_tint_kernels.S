// Hand-written AArch64 SIMD leaf kernels for exact certified binary64 RGBA
// bilinear scanline sampling and fused surface tint-atop (Normal mode +
// optional exact RNE rgba8 quantization).
//
// AAPCS64 contract: leaf functions clobber ONLY caller-saved registers
// (x0-x15, v0-v7, v16-v31). Callee-saved registers (x18-x30, v8-v15) and the
// stack pointer are never touched.
//
// Strict exactness contract (AGENTS.md Rule 2):
// - Zero FMA contraction in bilinear accumulation or tint math: strictly
//   separate `fmul` + `fadd` matching `-ffp-contract=off` scalar/NEON/SSE2.
// - Bilinear scanline certifies a pixel ONLY when all 4 channels satisfy
//   `bits((float)(approx - bound)) == bits((float)(approx + bound))`, where
//   `bound = 128 * DBL_EPSILON * max(|a0|,|a1|,|a2|,|a3|)`; any boundary,
//   non-finite, or uncertified pixel sets `retry_flags[i] = 1` for the exact
//   19-limb rational fallback.
// - Surface tint preserves `da <= 0.0f` (and NaN alpha) untouched bit-for-bit,
//   and fused `rgba8_quantized` uses `fcmlt`/`fcmgt` + `bsl` + `frintn` +
//   `fdiv` to preserve `-0.0f` and NaN lanes identically to Rust `f32::clamp`.

#if defined(__APPLE__)
#define FO_SYM(name) _##name
#else
#define FO_SYM(name) name
#endif

.text

// ============================================================================
// 1. futureox_asm_aarch64_bilinear_row_certified_f32x4
//
// Arguments (AAPCS64):
//   x0 = top_row   (const float*, points to src + iy * src_width * 4)
//   x1 = bot_row   (const float*, points to src + (iy + 1) * src_width * 4)
//   x2 = max_ix    (uint64_t, equals src_width - 1; valid ix satisfies ix < max_ix)
//   x3 = ix_buf    (const int32_t*)
//   x4 = u_buf     (const float*)
//   x5 = count     (size_t)
//   x6 = dst_rgba  (float*)
//   x7 = retry     (uint8_t*)
//   d0 = y         (double, exact promoted v in [0, 1])
//   s1 = opacity   (float)
//
// Returns:
//   x0 = retry_count (size_t)
// ============================================================================
.p2align 4
.globl FO_SYM(futureox_asm_aarch64_bilinear_row_certified_f32x4)
#if !defined(__APPLE__)
.type FO_SYM(futureox_asm_aarch64_bilinear_row_certified_f32x4), %function
#endif
FO_SYM(futureox_asm_aarch64_bilinear_row_certified_f32x4):
    // Keep x9 = retry_count = 0.
    mov  x9, #0
    cbz  x5, .Lbilin_done

    // Broadcast y (v28.2d), (1.0 - y) (v29.2d), 1.0 (v30.2d), 128*DBL_EPSILON = 2^-45 (v31.2d).
    dup  v28.2d, v0.d[0]
    fmov d2, #1.0
    dup  v30.2d, v2.d[0]
    fsub v29.2d, v30.2d, v28.2d

    // 2^-45 in IEEE-754 binary64 = 0x3D20_0000_0000_0000.
    movz x10, #0x3D20, lsl #48
    fmov d3, x10
    dup  v31.2d, v3.d[0]

    // Broadcast opacity (v27.4s), 0x7F800000 (v26.4s), 1.0f (s25) / 0.0f (s24).
    dup  v27.4s, v1.s[0]
    movz w10, #0x7F80, lsl #16
    dup  v26.4s, w10
    fmov s25, #1.0
    movi v24.4s, #0

.Lbilin_loop:
    // Load ix (signed 32-bit); unsigned compare `w11 >= x2` rejects ix < 0 AND ix >= src_width - 1.
    ldr  w11, [x3], #4
    ldr  s0,  [x4], #4
    // Unsigned compare: negative ix sign-extends to huge u64 via sxtw!
    sxtw x11, w11
    cmp  x11, x2
    b.hs .Lbilin_retry

    // Check u in [0.0f, 1.0f] (ordered comparisons reject NaN and out-of-range u).
    fcmp s0, #0.0
    b.mi .Lbilin_retry
    b.vs .Lbilin_retry
    fcmp s0, s25
    b.gt .Lbilin_retry

    // Compute byte offset `ix * 16`, load 4 corner RGBA pixels:
    // v4 = p0 (top-left), v5 = p1 (top-right), v6 = p2 (bot-left), v7 = p3 (bot-right).
    lsl  x12, x11, #4
    add  x13, x0, x12
    add  x14, x1, x12
    ldp  q4, q5, [x13]
    ldp  q6, q7, [x14]

    // Finiteness check across all 16 corner floats: `(bits & 0x7F800000) == 0x7F800000`.
    and  v16.16b, v4.16b, v26.16b
    and  v17.16b, v5.16b, v26.16b
    and  v18.16b, v6.16b, v26.16b
    and  v19.16b, v7.16b, v26.16b
    cmeq v16.4s, v16.4s, v26.4s
    cmeq v17.4s, v17.4s, v26.4s
    cmeq v18.4s, v18.4s, v26.4s
    cmeq v19.4s, v19.4s, v26.4s
    orr  v16.16b, v16.16b, v17.16b
    orr  v18.16b, v18.16b, v19.16b
    orr  v16.16b, v16.16b, v18.16b
    umaxv s16, v16.4s
    fmov w12, s16
    cbnz w12, .Lbilin_retry

    // Canonicalize -0.0f -> +0.0f on all 4 corners: `if p == 0.0f, clear all bits`.
    fcmeq v16.4s, v4.4s, #0.0
    fcmeq v17.4s, v5.4s, #0.0
    fcmeq v18.4s, v6.4s, #0.0
    fcmeq v19.4s, v7.4s, #0.0
    bic   v4.16b, v4.16b, v16.16b
    bic   v5.16b, v5.16b, v17.16b
    bic   v6.16b, v6.16b, v18.16b
    bic   v7.16b, v7.16b, v19.16b

    // Promote u -> x (v2.2d) and compute (1.0 - x) (v3.2d).
    fcvt d2, s0
    dup  v2.2d, v2.d[0]
    fsub v3.2d, v30.2d, v2.2d

    // --- Channels 0..1 (R, G) in binary64 ---
    fcvtl v16.2d, v4.2s   // a0_rg
    fcvtl v17.2d, v5.2s   // a1_rg
    fcvtl v18.2d, v6.2s   // a2_rg
    fcvtl v19.2d, v7.2s   // a3_rg

    // max_abs_rg -> v22.2d
    fabs  v20.2d, v16.2d
    fabs  v21.2d, v17.2d
    fmax  v20.2d, v20.2d, v21.2d
    fabs  v22.2d, v18.2d
    fabs  v23.2d, v19.2d
    fmax  v22.2d, v22.2d, v23.2d
    fmax  v22.2d, v20.2d, v22.2d

    // left_rg = a0*(1-x) + a1*x; right_rg = a2*(1-x) + a3*x; approx_rg = left*(1-y) + right*y
    fmul  v20.2d, v16.2d, v3.2d
    fmul  v21.2d, v17.2d, v2.2d
    fadd  v20.2d, v20.2d, v21.2d
    fmul  v21.2d, v18.2d, v3.2d
    fmul  v23.2d, v19.2d, v2.2d
    fadd  v21.2d, v21.2d, v23.2d
    fmul  v20.2d, v20.2d, v29.2d
    fmul  v21.2d, v21.2d, v28.2d
    fadd  v20.2d, v20.2d, v21.2d

    // bound_rg = 2^-45 * max_abs_rg; lower_rg = (float)(approx - bound); upper_rg = (float)(approx + bound)
    fmul  v22.2d, v22.2d, v31.2d
    fsub  v21.2d, v20.2d, v22.2d
    fadd  v23.2d, v20.2d, v22.2d
    fcvtn v0.2s, v21.2d
    fcvtn v1.2s, v23.2d

    // --- Channels 2..3 (B, A) in binary64 ---
    fcvtl2 v16.2d, v4.4s  // a0_ba
    fcvtl2 v17.2d, v5.4s  // a1_ba
    fcvtl2 v18.2d, v6.4s  // a2_ba
    fcvtl2 v19.2d, v7.4s  // a3_ba

    fabs  v20.2d, v16.2d
    fabs  v21.2d, v17.2d
    fmax  v20.2d, v20.2d, v21.2d
    fabs  v22.2d, v18.2d
    fabs  v23.2d, v19.2d
    fmax  v22.2d, v22.2d, v23.2d
    fmax  v22.2d, v20.2d, v22.2d

    fmul  v20.2d, v16.2d, v3.2d
    fmul  v21.2d, v17.2d, v2.2d
    fadd  v20.2d, v20.2d, v21.2d
    fmul  v21.2d, v18.2d, v3.2d
    fmul  v23.2d, v19.2d, v2.2d
    fadd  v21.2d, v21.2d, v23.2d
    fmul  v20.2d, v20.2d, v29.2d
    fmul  v21.2d, v21.2d, v28.2d
    fadd  v20.2d, v20.2d, v21.2d

    fmul  v22.2d, v22.2d, v31.2d
    fsub  v21.2d, v20.2d, v22.2d
    fadd  v23.2d, v20.2d, v22.2d
    fcvtn2 v0.4s, v21.2d
    fcvtn2 v1.4s, v23.2d

    // Certify: all 4 lanes have identical binary32 bit patterns (`lower == upper`).
    cmeq  v16.4s, v0.4s, v1.4s
    uminv s16, v16.4s
    fmov  w12, s16
    cbz   w12, .Lbilin_retry

    // Certified 0-ULP! Scale by opacity and store RGBA pixel, flag = 0.
    fmul  v0.4s, v0.4s, v27.4s
    str   q0, [x6], #16
    strb  wzr, [x7], #1
    subs  x5, x5, #1
    b.ne  .Lbilin_loop
    b     .Lbilin_done

.Lbilin_retry:
    mov   w12, #1
    strb  w12, [x7], #1
    add   x6, x6, #16
    add   x9, x9, #1
    subs  x5, x5, #1
    b.ne  .Lbilin_loop

.Lbilin_done:
    mov   x0, x9
    ret
#if !defined(__APPLE__)
.size FO_SYM(futureox_asm_aarch64_bilinear_row_certified_f32x4), .-FO_SYM(futureox_asm_aarch64_bilinear_row_certified_f32x4)
#endif

// ============================================================================
// 2. futureox_asm_aarch64_apply_tint_normal_f32x4
//
// Arguments (AAPCS64):
//   x0 = pixels_f32x4   (float*, in-place)
//   x1 = pixel_count    (size_t)
//   x2 = tint           (const float[4], caller verified tint[3] > 0.0f)
//   w3 = quantize_rgba8 (int, 0 = none, nonzero = fused exact rgba8_quantized)
// ============================================================================
.p2align 4
.globl FO_SYM(futureox_asm_aarch64_apply_tint_normal_f32x4)
#if !defined(__APPLE__)
.type FO_SYM(futureox_asm_aarch64_apply_tint_normal_f32x4), %function
#endif
FO_SYM(futureox_asm_aarch64_apply_tint_normal_f32x4):
    cbz  x1, .Ltint_done

    // Load tint = [tr, tg, tb, sa]; build v0 = [tr, tg, tb, 1.0f] and v1 = [inv, inv, inv, 0.0f]
    // so for da > 0: out = v0 * da + p * v1 = [tr*da + pr*inv, tg*da + pg*inv, tb*da + pb*inv, 1*da + da*0].
    // Wait: to keep `out.a === da` bit-for-bit (even for da = +Inf where 0 * Inf = NaN!),
    // we insert `da` directly into lane 3 via `ins` instead of multiplying by 0!
    ldr  q0, [x2]
    fmov s2, #1.0
    dup  s5, v0.s[3]          // sa = tint[3]
    fsub s1, s2, s5           // inv = 1.0f - sa
    dup  v1.4s, v1.s[0]       // v1 = [inv, inv, inv, inv]
    movi v2.4s, #0            // zero = 0.0f
    fmov s3, #1.0
    dup  v3.4s, v3.s[0]       // one = 1.0f
    movz w4, #0x437F, lsl #16 // 255.0f = 0x437F0000
    fmov s4, w4
    dup  v4.4s, v4.s[0]       // c255 = 255.0f

    cbnz w3, .Ltint_quant_loop2

    // ---- Unquantized Normal tint (2-pixel unrolled) ----
.Ltint_unq_loop2:
    cmp  x1, #2
    b.lo .Ltint_unq_tail
    ldp  q16, q17, [x0]

    // Pixel 0: mask = (da > 0.0f) across all 4 lanes.
    dup  v18.4s, v16.s[3]
    fcmgt v20.4s, v18.4s, #0.0
    fmul v22.4s, v0.4s, v18.4s
    fmul v24.4s, v16.4s, v1.4s
    fadd v22.4s, v22.4s, v24.4s
    ins  v22.s[3], v16.s[3]
    bsl  v20.16b, v22.16b, v16.16b

    // Pixel 1.
    dup  v19.4s, v17.s[3]
    fcmgt v21.4s, v19.4s, #0.0
    fmul v23.4s, v0.4s, v19.4s
    fmul v25.4s, v17.4s, v1.4s
    fadd v23.4s, v23.4s, v25.4s
    ins  v23.s[3], v17.s[3]
    bsl  v21.16b, v23.16b, v17.16b

    stp  q20, q21, [x0], #32
    sub  x1, x1, #2
    b    .Ltint_unq_loop2

.Ltint_unq_tail:
    cbz  x1, .Ltint_done
    ldr  q16, [x0]
    dup  v18.4s, v16.s[3]
    fcmgt v20.4s, v18.4s, #0.0
    fmul v22.4s, v0.4s, v18.4s
    fmul v24.4s, v16.4s, v1.4s
    fadd v22.4s, v22.4s, v24.4s
    ins  v22.s[3], v16.s[3]
    bsl  v20.16b, v22.16b, v16.16b
    str  q20, [x0]
    ret

    // ---- Quantized Normal tint (2-pixel unrolled, fused exact RNE rgba8_quantized) ----
.Ltint_quant_loop2:
    cmp  x1, #2
    b.lo .Ltint_quant_tail
    ldp  q16, q17, [x0]

    // Pixel 0 tint_atop:
    dup   v18.4s, v16.s[3]
    fcmgt v20.4s, v18.4s, #0.0
    fmul  v22.4s, v0.4s, v18.4s
    fmul  v24.4s, v16.4s, v1.4s
    fadd  v22.4s, v22.4s, v24.4s
    ins   v22.s[3], v16.s[3]
    // Exact Rust `sanitize_unit`: keeps -0.0 and maps negative and NaN to +0.0.
    fcmge v24.4s, v22.4s, #0.0
    bsl   v24.16b, v22.16b, v2.16b
    fcmgt v26.4s, v24.4s, v3.4s
    bsl   v26.16b, v3.16b, v24.16b
    fmul  v26.4s, v26.4s, v4.4s
    frintn v26.4s, v26.4s
    fdiv  v26.4s, v26.4s, v4.4s
    bsl   v20.16b, v26.16b, v16.16b

    // Pixel 1 tint_atop:
    dup   v19.4s, v17.s[3]
    fcmgt v21.4s, v19.4s, #0.0
    fmul  v23.4s, v0.4s, v19.4s
    fmul  v25.4s, v17.4s, v1.4s
    fadd  v23.4s, v23.4s, v25.4s
    ins   v23.s[3], v17.s[3]
    fcmge v25.4s, v23.4s, #0.0
    bsl   v25.16b, v23.16b, v2.16b
    fcmgt v27.4s, v25.4s, v3.4s
    bsl   v27.16b, v3.16b, v25.16b
    fmul  v27.4s, v27.4s, v4.4s
    frintn v27.4s, v27.4s
    fdiv  v27.4s, v27.4s, v4.4s
    bsl   v21.16b, v27.16b, v17.16b

    stp   q20, q21, [x0], #32
    sub   x1, x1, #2
    b     .Ltint_quant_loop2

.Ltint_quant_tail:
    cbz   x1, .Ltint_done
    ldr   q16, [x0]
    dup   v18.4s, v16.s[3]
    fcmgt v20.4s, v18.4s, #0.0
    fmul  v22.4s, v0.4s, v18.4s
    fmul  v24.4s, v16.4s, v1.4s
    fadd  v22.4s, v22.4s, v24.4s
    ins   v22.s[3], v16.s[3]
    fcmge v24.4s, v22.4s, #0.0
    bsl   v24.16b, v22.16b, v2.16b
    fcmgt v26.4s, v24.4s, v3.4s
    bsl   v26.16b, v3.16b, v24.16b
    fmul  v26.4s, v26.4s, v4.4s
    frintn v26.4s, v26.4s
    fdiv  v26.4s, v26.4s, v4.4s
    bsl   v20.16b, v26.16b, v16.16b
    str   q20, [x0]

.Ltint_done:
    ret
#if !defined(__APPLE__)
.size FO_SYM(futureox_asm_aarch64_apply_tint_normal_f32x4), .-FO_SYM(futureox_asm_aarch64_apply_tint_normal_f32x4)
.section .note.GNU-stack,"",%progbits
#endif
