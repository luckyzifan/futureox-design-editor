// Hand-written AArch64 NEON/FP assembly kernels for futureox-design-native-accel.
//
// Six AAPCS64 leaf routines (zero stack frame, only caller-saved GPRs x0-x15
// and caller-saved SIMD registers v0-v7, v16-v31; never touches platform x18
// or callee-saved v8-v15):
//   - futureox_asm_aarch64_exact_line_exponents: 64-word unrolled umax/umin scan.
//   - futureox_asm_aarch64_box_blur_exact_rgba_middle: 2x-pipelined fdiv.2d RGBA box blur.
//   - futureox_asm_aarch64_box_blur_exact_alpha_middle: 4-wide vector fdiv.2d alpha box blur.
//   - futureox_asm_aarch64_f32_to_f16: FPCR/NaN-guarded 16-lane fcvtn/fcvtn2.
//   - futureox_asm_aarch64_f16_to_f32: FPCR/NaN-guarded 16-lane fcvtl/fcvtl2.
//   - futureox_asm_aarch64_shade_solid_normal_masked: branchless 4-pixel NEON + zero-block skip.

#if defined(__APPLE__)
#define FO_SYM(name) _##name
#else
#define FO_SYM(name) name
#endif

.text

// -----------------------------------------------------------------------------
// int32_t futureox_asm_aarch64_exact_line_exponents(
//     const uint32_t* words, size_t count, uint32_t* out_max, uint32_t* out_min_m1)
// Returns 0 on early reject (max_bits > 0x3f800000), 1 on full scan.
// -----------------------------------------------------------------------------
.p2align 4
.globl FO_SYM(futureox_asm_aarch64_exact_line_exponents)
#if !defined(__APPLE__)
.type FO_SYM(futureox_asm_aarch64_exact_line_exponents), %function
#endif
FO_SYM(futureox_asm_aarch64_exact_line_exponents):
    movi v0.4s, #0
    movi v1.4s, #0
    movi v20.4s, #0
    movi v21.4s, #0
    mvni v16.4s, #0
    mvni v17.4s, #0
    mvni v22.4s, #0
    mvni v23.4s, #0
    mov w4, #1
    dup v2.4s, w4
    movz w5, #0x3f80, lsl #16
.Lexp_block256:
    cmp x1, #256
    b.lo .Lexp_vec16
    mov x8, #16
.Lexp_inner16:
    ldp q4, q5, [x0], #32
    ldp q6, q7, [x0], #32
    umax v0.4s, v0.4s, v4.4s
    umax v1.4s, v1.4s, v5.4s
    umax v20.4s, v20.4s, v6.4s
    umax v21.4s, v21.4s, v7.4s
    sub v4.4s, v4.4s, v2.4s
    sub v5.4s, v5.4s, v2.4s
    sub v6.4s, v6.4s, v2.4s
    sub v7.4s, v7.4s, v2.4s
    umin v16.4s, v16.4s, v4.4s
    umin v17.4s, v17.4s, v5.4s
    umin v22.4s, v22.4s, v6.4s
    umin v23.4s, v23.4s, v7.4s
    subs x8, x8, #1
    b.ne .Lexp_inner16
    umax v24.4s, v0.4s, v1.4s
    umax v25.4s, v20.4s, v21.4s
    umax v24.4s, v24.4s, v25.4s
    umaxv s24, v24.4s
    fmov w6, s24
    cmp w6, w5
    b.hi .Lexp_reject
    sub x1, x1, #256
    b .Lexp_block256
.Lexp_vec16:
    cmp x1, #16
    b.lo .Lexp_merge
    ldp q4, q5, [x0], #32
    ldp q6, q7, [x0], #32
    umax v0.4s, v0.4s, v4.4s
    umax v1.4s, v1.4s, v5.4s
    umax v20.4s, v20.4s, v6.4s
    umax v21.4s, v21.4s, v7.4s
    sub v4.4s, v4.4s, v2.4s
    sub v5.4s, v5.4s, v2.4s
    sub v6.4s, v6.4s, v2.4s
    sub v7.4s, v7.4s, v2.4s
    umin v16.4s, v16.4s, v4.4s
    umin v17.4s, v17.4s, v5.4s
    umin v22.4s, v22.4s, v6.4s
    umin v23.4s, v23.4s, v7.4s
    sub x1, x1, #16
    b .Lexp_vec16
.Lexp_merge:
    umax v0.4s, v0.4s, v1.4s
    umax v20.4s, v20.4s, v21.4s
    umax v0.4s, v0.4s, v20.4s
    umin v16.4s, v16.4s, v17.4s
    umin v22.4s, v22.4s, v23.4s
    umin v1.4s, v16.4s, v22.4s
.Lexp_vec4:
    cmp x1, #4
    b.lo .Lexp_reduce
    ldr q4, [x0], #16
    umax v0.4s, v0.4s, v4.4s
    sub v4.4s, v4.4s, v2.4s
    umin v1.4s, v1.4s, v4.4s
    sub x1, x1, #4
    b .Lexp_vec4
.Lexp_reduce:
    umaxv s16, v0.4s
    fmov w6, s16
    uminv s17, v1.4s
    fmov w7, s17
.Lexp_tail:
    cbz x1, .Lexp_done
    ldr w8, [x0], #4
    cmp w8, w6
    csel w6, w8, w6, hi
    sub w9, w8, #1
    cmp w9, w7
    csel w7, w9, w7, lo
    sub x1, x1, #1
    b .Lexp_tail
.Lexp_done:
    str w6, [x2]
    str w7, [x3]
    mov w0, #1
    ret
.Lexp_reject:
    mov w0, #0
    ret
#if !defined(__APPLE__)
.size FO_SYM(futureox_asm_aarch64_exact_line_exponents), .-FO_SYM(futureox_asm_aarch64_exact_line_exponents)
#endif

// -----------------------------------------------------------------------------
// void futureox_asm_aarch64_box_blur_exact_rgba_middle(
//     double sum[4], const float* enter, const float* leave,
//     float* dst, size_t count, double denom)
// 2x-pipelined exact f64 sliding window with overlapped fdiv.2d pairs.
// -----------------------------------------------------------------------------
.p2align 4
.globl FO_SYM(futureox_asm_aarch64_box_blur_exact_rgba_middle)
#if !defined(__APPLE__)
.type FO_SYM(futureox_asm_aarch64_box_blur_exact_rgba_middle), %function
#endif
FO_SYM(futureox_asm_aarch64_box_blur_exact_rgba_middle):
    cbz x4, .Lbox_rgba_ret
    dup v2.2d, v0.d[0]
    ldp q0, q1, [x0]
.Lbox_rgba_pair:
    cmp x4, #2
    b.lo .Lbox_rgba_tail
    // Load enter/leave for 2 pixels and compute exact deltas off the critical path:
    // because exact_line_by_exponents guarantees all samples are exact integer
    // multiples of 2^(min_e-150) with sums < 2^52, sum + (enter - leave) is
    // bit-identical to (sum + enter) - leave while halving loop-carried latency.
    ldp q6, q22, [x1], #32
    ldp q7, q23, [x2], #32
    fdiv v4.2d, v0.2d, v2.2d
    fdiv v5.2d, v1.2d, v2.2d
    fcvtl v16.2d, v6.2s
    fcvtl2 v17.2d, v6.4s
    fcvtl v18.2d, v7.2s
    fcvtl2 v19.2d, v7.4s
    fsub v16.2d, v16.2d, v18.2d
    fsub v17.2d, v17.2d, v19.2d
    fcvtl v24.2d, v22.2s
    fcvtl2 v25.2d, v22.4s
    fcvtl v26.2d, v23.2s
    fcvtl2 v27.2d, v23.4s
    fsub v24.2d, v24.2d, v26.2d
    fsub v25.2d, v25.2d, v27.2d
    // Advance pixel 0 -> pixel 1 sum, start pixel 1 division, then advance -> pixel 2 sum.
    fadd v0.2d, v0.2d, v16.2d
    fadd v1.2d, v1.2d, v17.2d
    fdiv v20.2d, v0.2d, v2.2d
    fdiv v21.2d, v1.2d, v2.2d
    fadd v0.2d, v0.2d, v24.2d
    fadd v1.2d, v1.2d, v25.2d
    // Narrow and store both pixels.
    fcvtn v4.2s, v4.2d
    fcvtn2 v4.4s, v5.2d
    fcvtn v20.2s, v20.2d
    fcvtn2 v20.4s, v21.2d
    stp q4, q20, [x3], #32
    sub x4, x4, #2
    b .Lbox_rgba_pair
.Lbox_rgba_tail:
    cbz x4, .Lbox_rgba_store
    fdiv v4.2d, v0.2d, v2.2d
    fdiv v5.2d, v1.2d, v2.2d
    ldr q6, [x1], #16
    ldr q7, [x2], #16
    fcvtl v16.2d, v6.2s
    fcvtl2 v17.2d, v6.4s
    fadd v0.2d, v0.2d, v16.2d
    fadd v1.2d, v1.2d, v17.2d
    fcvtl v18.2d, v7.2s
    fcvtl2 v19.2d, v7.4s
    fsub v0.2d, v0.2d, v18.2d
    fsub v1.2d, v1.2d, v19.2d
    fcvtn v4.2s, v4.2d
    fcvtn2 v4.4s, v5.2d
    str q4, [x3], #16
.Lbox_rgba_store:
    stp q0, q1, [x0]
.Lbox_rgba_ret:
    ret
#if !defined(__APPLE__)
.size FO_SYM(futureox_asm_aarch64_box_blur_exact_rgba_middle), .-FO_SYM(futureox_asm_aarch64_box_blur_exact_rgba_middle)
#endif

// -----------------------------------------------------------------------------
// void futureox_asm_aarch64_box_blur_exact_alpha_middle(
//     double* sum_ptr, const float* enter, const float* leave,
//     float* dst, size_t count, double denom)
// Batches 4 consecutive exact f64 sums into two parallel fdiv.2d divisions.
// -----------------------------------------------------------------------------
.p2align 4
.globl FO_SYM(futureox_asm_aarch64_box_blur_exact_alpha_middle)
#if !defined(__APPLE__)
.type FO_SYM(futureox_asm_aarch64_box_blur_exact_alpha_middle), %function
#endif
FO_SYM(futureox_asm_aarch64_box_blur_exact_alpha_middle):
    cbz x4, .Lbox_alpha_ret
    dup v2.2d, v0.d[0]
    ldr d0, [x0]
    movi v3.2d, #0
.Lbox_alpha_vec4:
    cmp x4, #4
    b.lo .Lbox_alpha_tail
    // Tree prefix sum over 4 exact deltas breaks the 4-pixel serial fadd/fsub
    // recurrence into a single loop-carried fadd per 4 pixels (exact in binary64
    // because |sum of 4 deltas| < 2^53).
    ldr q6, [x1], #16
    ldr q7, [x2], #16
    fcvtl v16.2d, v6.2s
    fcvtl2 v17.2d, v6.4s
    fcvtl v18.2d, v7.2s
    fcvtl2 v19.2d, v7.4s
    // v16 = {d0, d1}, v17 = {d2, d3}
    fsub v16.2d, v16.2d, v18.2d
    fsub v17.2d, v17.2d, v19.2d
    // v20 = {0, d0}, v21 = {d0+d1, d0+d1}
    ext v20.16b, v3.16b, v16.16b, #8
    faddp d22, v16.2d
    dup v21.2d, v22.d[0]
    // v23 = {0, d2}, v24 = {d0+d1, d0+d1+d2}
    ext v23.16b, v3.16b, v17.16b, #8
    fadd v24.2d, v21.2d, v23.2d
    // total4 = (d0+d1) + (d2+d3)
    faddp d25, v17.2d
    fadd d25, d22, d25
    // Broadcast current sum and add exact prefix offsets in parallel!
    dup v26.2d, v0.d[0]
    fadd v4.2d, v26.2d, v20.2d
    fadd v5.2d, v26.2d, v24.2d
    // Only ONE loop-carried fadd per 4 pixels!
    fadd d0, d0, d25
    fdiv v4.2d, v4.2d, v2.2d
    fdiv v5.2d, v5.2d, v2.2d
    fcvtn v4.2s, v4.2d
    fcvtn2 v4.4s, v5.2d
    str q4, [x3], #16
    sub x4, x4, #4
    b .Lbox_alpha_vec4
.Lbox_alpha_tail:
    cbz x4, .Lbox_alpha_store
    fdiv d4, d0, d2
    fcvt s4, d4
    str s4, [x3], #4
    ldr s6, [x1], #4
    ldr s7, [x2], #4
    fcvt d6, s6
    fcvt d7, s7
    fadd d0, d0, d6
    fsub d0, d0, d7
    sub x4, x4, #1
    b .Lbox_alpha_tail
.Lbox_alpha_store:
    str d0, [x0]
.Lbox_alpha_ret:
    ret
#if !defined(__APPLE__)
.size FO_SYM(futureox_asm_aarch64_box_blur_exact_alpha_middle), .-FO_SYM(futureox_asm_aarch64_box_blur_exact_alpha_middle)
#endif

// -----------------------------------------------------------------------------
// size_t futureox_asm_aarch64_f32_to_f16(
//     const float* src, uint16_t* dst, size_t count)
// Hardware 16-lane fcvtn/fcvtn2 guarded by default IEEE FPCR (AHP=DN=FZ=FZ16=RMode=0)
// and per-block NaN detection so every NaN payload matches `half::f16::from_f32_const`.
// Returns the number of elements converted from the start of the slice.
// -----------------------------------------------------------------------------
.p2align 4
.globl FO_SYM(futureox_asm_aarch64_f32_to_f16)
#if !defined(__APPLE__)
.type FO_SYM(futureox_asm_aarch64_f32_to_f16), %function
#endif
FO_SYM(futureox_asm_aarch64_f32_to_f16):
    mov x8, #0
    cbz x2, .Lf32_f16_ret
    mrs x3, fpcr
    movz x4, #0x07c8, lsl #16
    tst x3, x4
    b.ne .Lf32_f16_ret
    movz w5, #0xffff
    movk w5, #0x7fff, lsl #16
    dup v30.4s, w5
    movz w6, #0x7f80, lsl #16
.Lf32_f16_vec16:
    cmp x2, #16
    b.lo .Lf32_f16_vec4
    ld1 {v0.4s, v1.4s, v2.4s, v3.4s}, [x0]
    and v16.16b, v0.16b, v30.16b
    and v17.16b, v1.16b, v30.16b
    and v18.16b, v2.16b, v30.16b
    and v19.16b, v3.16b, v30.16b
    umax v16.4s, v16.4s, v17.4s
    umax v18.4s, v18.4s, v19.4s
    umax v16.4s, v16.4s, v18.4s
    umaxv s16, v16.4s
    fmov w7, s16
    cmp w7, w6
    b.hi .Lf32_f16_ret
    fcvtn v4.4h, v0.4s
    fcvtn2 v4.8h, v1.4s
    fcvtn v5.4h, v2.4s
    fcvtn2 v5.8h, v3.4s
    st1 {v4.8h, v5.8h}, [x1], #32
    add x0, x0, #64
    sub x2, x2, #16
    add x8, x8, #16
    b .Lf32_f16_vec16
.Lf32_f16_vec4:
    cmp x2, #4
    b.lo .Lf32_f16_tail
    ld1 {v0.4s}, [x0]
    and v16.16b, v0.16b, v30.16b
    umaxv s16, v16.4s
    fmov w7, s16
    cmp w7, w6
    b.hi .Lf32_f16_ret
    fcvtn v4.4h, v0.4s
    str d4, [x1], #8
    add x0, x0, #16
    sub x2, x2, #4
    add x8, x8, #4
    b .Lf32_f16_vec4
.Lf32_f16_tail:
    cbz x2, .Lf32_f16_ret
    ldr w7, [x0]
    and w9, w7, w5
    cmp w9, w6
    b.hi .Lf32_f16_ret
    fmov s0, w7
    fcvt h0, s0
    str h0, [x1], #2
    add x0, x0, #4
    sub x2, x2, #1
    add x8, x8, #1
    b .Lf32_f16_tail
.Lf32_f16_ret:
    mov x0, x8
    ret
#if !defined(__APPLE__)
.size FO_SYM(futureox_asm_aarch64_f32_to_f16), .-FO_SYM(futureox_asm_aarch64_f32_to_f16)
#endif

// -----------------------------------------------------------------------------
// size_t futureox_asm_aarch64_f16_to_f32(
//     const uint16_t* src, float* dst, size_t count)
// Hardware 16-lane fcvtl/fcvtl2 guarded by default IEEE FPCR and NaN detection
// so sNaN/qNaN payloads match `half::f16::to_f32_const` bit-for-bit.
// -----------------------------------------------------------------------------
.p2align 4
.globl FO_SYM(futureox_asm_aarch64_f16_to_f32)
#if !defined(__APPLE__)
.type FO_SYM(futureox_asm_aarch64_f16_to_f32), %function
#endif
FO_SYM(futureox_asm_aarch64_f16_to_f32):
    mov x8, #0
    cbz x2, .Lf16_f32_ret
    mrs x3, fpcr
    movz x4, #0x07c8, lsl #16
    tst x3, x4
    b.ne .Lf16_f32_ret
    movz w5, #0x7fff
    dup v30.8h, w5
    movz w6, #0x7c00
.Lf16_f32_vec16:
    cmp x2, #16
    b.lo .Lf16_f32_vec4
    ld1 {v0.8h, v1.8h}, [x0]
    and v16.16b, v0.16b, v30.16b
    and v17.16b, v1.16b, v30.16b
    umax v16.8h, v16.8h, v17.8h
    umaxv h16, v16.8h
    umov w7, v16.h[0]
    cmp w7, w6
    b.hi .Lf16_f32_ret
    fcvtl v4.4s, v0.4h
    fcvtl2 v5.4s, v0.8h
    fcvtl v6.4s, v1.4h
    fcvtl2 v7.4s, v1.8h
    st1 {v4.4s, v5.4s, v6.4s, v7.4s}, [x1], #64
    add x0, x0, #32
    sub x2, x2, #16
    add x8, x8, #16
    b .Lf16_f32_vec16
.Lf16_f32_vec4:
    cmp x2, #4
    b.lo .Lf16_f32_tail
    ldr d0, [x0]
    and v16.8b, v0.8b, v30.8b
    umaxv h16, v16.4h
    umov w7, v16.h[0]
    cmp w7, w6
    b.hi .Lf16_f32_ret
    fcvtl v4.4s, v0.4h
    str q4, [x1], #16
    add x0, x0, #8
    sub x2, x2, #4
    add x8, x8, #4
    b .Lf16_f32_vec4
.Lf16_f32_tail:
    cbz x2, .Lf16_f32_ret
    ldrh w7, [x0]
    and w9, w7, w5
    cmp w9, w6
    b.hi .Lf16_f32_ret
    ins v0.h[0], w7
    fcvt s0, h0
    str s0, [x1], #4
    add x0, x0, #2
    sub x2, x2, #1
    add x8, x8, #1
    b .Lf16_f32_tail
.Lf16_f32_ret:
    mov x0, x8
    ret
#if !defined(__APPLE__)
.size FO_SYM(futureox_asm_aarch64_f16_to_f32), .-FO_SYM(futureox_asm_aarch64_f16_to_f32)
#endif

// -----------------------------------------------------------------------------
// size_t futureox_asm_aarch64_shade_solid_normal_masked(
//     float* dst_f32x4, const float* masks_f32, size_t count, const float color[4])
// Branchless 4-pixel NEON normal source-over with fast all-zero mask skip.
// Zero FMA contraction: exact fsub + fmul + fadd matches Rust `Pixel::over_normal`.
// -----------------------------------------------------------------------------
.p2align 4
.globl FO_SYM(futureox_asm_aarch64_shade_solid_normal_masked)
#if !defined(__APPLE__)
.type FO_SYM(futureox_asm_aarch64_shade_solid_normal_masked), %function
#endif
FO_SYM(futureox_asm_aarch64_shade_solid_normal_masked):
    mov x4, #0
    cbz x2, .Lsolid_ret
    ldr q0, [x3]
    movi v1.4s, #0
    fmov v2.4s, #1.0
    // Precompute exact color * 1.0f (v31) and 1.0f - color_one.a (v30) for the
    // common interior mask == 1.0f fast path. Preserves 0-ULP even for sNaN.
    movz w8, #0x7f80, lsl #16
    dup v23.4s, w8
    fmul v31.4s, v0.4s, v2.4s
    dup v29.4s, v31.s[3]
    fsub v30.4s, v2.4s, v29.4s
    fcmgt v21.4s, v29.4s, v1.4s
    fcmlt v29.4s, v29.4s, v23.4s
    and v29.16b, v21.16b, v29.16b
    fmov w7, s29
.Lsolid_vec4:
    cmp x2, #4
    b.lo .Lsolid_tail
    ldr q3, [x1], #16
    fcmle v20.4s, v3.4s, v1.4s
    uminv s21, v20.4s
    fmov w5, s21
    cmn w5, #1
    b.eq .Lsolid_skip4
    // Fast path for interior 4-pixel blocks where every coverage == 1.0f.
    fcmeq v22.4s, v3.4s, v2.4s
    uminv s21, v22.4s
    fmov w5, s21
    cmn w5, #1
    b.eq .Lsolid_one4
    // Active count = 4 + sum(v20) where inactive lanes are -1 and active lanes are 0.
    addv s21, v20.4s
    fmov w6, s21
    add w6, w6, #4
    add x4, x4, w6, uxtw
    ld1 {v4.4s, v5.4s, v6.4s, v7.4s}, [x0]

    // Pixel 0
    fmul v16.4s, v0.4s, v3.s[0]
    dup v24.4s, v16.s[3]
    dup v25.4s, v4.s[3]
    fsub v26.4s, v2.4s, v24.4s
    fmul v26.4s, v4.4s, v26.4s
    fadd v26.4s, v16.4s, v26.4s
    fcmgt v27.4s, v25.4s, v1.4s
    fcmlt v21.4s, v25.4s, v23.4s
    and v27.16b, v27.16b, v21.16b
    bsl v27.16b, v26.16b, v16.16b
    fcmgt v28.4s, v24.4s, v1.4s
    fcmlt v21.4s, v24.4s, v23.4s
    and v28.16b, v28.16b, v21.16b
    dup v29.4s, v20.s[0]
    bic v28.16b, v28.16b, v29.16b
    bsl v28.16b, v27.16b, v4.16b
    mov v4.16b, v28.16b

    // Pixel 1
    fmul v17.4s, v0.4s, v3.s[1]
    dup v24.4s, v17.s[3]
    dup v25.4s, v5.s[3]
    fsub v26.4s, v2.4s, v24.4s
    fmul v26.4s, v5.4s, v26.4s
    fadd v26.4s, v17.4s, v26.4s
    fcmgt v27.4s, v25.4s, v1.4s
    fcmlt v21.4s, v25.4s, v23.4s
    and v27.16b, v27.16b, v21.16b
    bsl v27.16b, v26.16b, v17.16b
    fcmgt v28.4s, v24.4s, v1.4s
    fcmlt v21.4s, v24.4s, v23.4s
    and v28.16b, v28.16b, v21.16b
    dup v29.4s, v20.s[1]
    bic v28.16b, v28.16b, v29.16b
    bsl v28.16b, v27.16b, v5.16b
    mov v5.16b, v28.16b

    // Pixel 2
    fmul v18.4s, v0.4s, v3.s[2]
    dup v24.4s, v18.s[3]
    dup v25.4s, v6.s[3]
    fsub v26.4s, v2.4s, v24.4s
    fmul v26.4s, v6.4s, v26.4s
    fadd v26.4s, v18.4s, v26.4s
    fcmgt v27.4s, v25.4s, v1.4s
    fcmlt v21.4s, v25.4s, v23.4s
    and v27.16b, v27.16b, v21.16b
    bsl v27.16b, v26.16b, v18.16b
    fcmgt v28.4s, v24.4s, v1.4s
    fcmlt v21.4s, v24.4s, v23.4s
    and v28.16b, v28.16b, v21.16b
    dup v29.4s, v20.s[2]
    bic v28.16b, v28.16b, v29.16b
    bsl v28.16b, v27.16b, v6.16b
    mov v6.16b, v28.16b

    // Pixel 3
    fmul v19.4s, v0.4s, v3.s[3]
    dup v24.4s, v19.s[3]
    dup v25.4s, v7.s[3]
    fsub v26.4s, v2.4s, v24.4s
    fmul v26.4s, v7.4s, v26.4s
    fadd v26.4s, v19.4s, v26.4s
    fcmgt v27.4s, v25.4s, v1.4s
    fcmlt v21.4s, v25.4s, v23.4s
    and v27.16b, v27.16b, v21.16b
    bsl v27.16b, v26.16b, v19.16b
    fcmgt v28.4s, v24.4s, v1.4s
    fcmlt v21.4s, v24.4s, v23.4s
    and v28.16b, v28.16b, v21.16b
    dup v29.4s, v20.s[3]
    bic v28.16b, v28.16b, v29.16b
    bsl v28.16b, v27.16b, v7.16b
    mov v7.16b, v28.16b

    st1 {v4.4s, v5.4s, v6.4s, v7.4s}, [x0], #64
    sub x2, x2, #4
    b .Lsolid_vec4
.Lsolid_one4:
    add x4, x4, #4
    cbz w7, .Lsolid_skip4
    ld1 {v4.4s, v5.4s, v6.4s, v7.4s}, [x0]
    fmul v16.4s, v4.4s, v30.4s
    fmul v17.4s, v5.4s, v30.4s
    fmul v18.4s, v6.4s, v30.4s
    fmul v19.4s, v7.4s, v30.4s
    dup v24.4s, v4.s[3]
    dup v25.4s, v5.s[3]
    dup v26.4s, v6.s[3]
    dup v27.4s, v7.s[3]
    fadd v16.4s, v31.4s, v16.4s
    fadd v17.4s, v31.4s, v17.4s
    fadd v18.4s, v31.4s, v18.4s
    fadd v19.4s, v31.4s, v19.4s
    fcmgt v21.4s, v24.4s, v1.4s
    fcmlt v24.4s, v24.4s, v23.4s
    and v24.16b, v21.16b, v24.16b
    fcmgt v21.4s, v25.4s, v1.4s
    fcmlt v25.4s, v25.4s, v23.4s
    and v25.16b, v21.16b, v25.16b
    fcmgt v21.4s, v26.4s, v1.4s
    fcmlt v26.4s, v26.4s, v23.4s
    and v26.16b, v21.16b, v26.16b
    fcmgt v21.4s, v27.4s, v1.4s
    fcmlt v27.4s, v27.4s, v23.4s
    and v27.16b, v21.16b, v27.16b
    bsl v24.16b, v16.16b, v31.16b
    bsl v25.16b, v17.16b, v31.16b
    bsl v26.16b, v18.16b, v31.16b
    bsl v27.16b, v19.16b, v31.16b
    st1 {v24.4s, v25.4s, v26.4s, v27.4s}, [x0], #64
    sub x2, x2, #4
    b .Lsolid_vec4
.Lsolid_skip4:
    add x0, x0, #64
    sub x2, x2, #4
    b .Lsolid_vec4
.Lsolid_tail:
    cbz x2, .Lsolid_ret
    ldr s3, [x1], #4
    fcmp s3, #0.0
    b.ls .Lsolid_tail_skip
    add x4, x4, #1
    dup v3.4s, v3.s[0]
    fmul v16.4s, v0.4s, v3.4s
    dup v24.4s, v16.s[3]
    fcmgt v28.4s, v24.4s, v1.4s
    fcmlt v21.4s, v24.4s, v23.4s
    and v28.16b, v28.16b, v21.16b
    fmov w5, s28
    cbz w5, .Lsolid_tail_skip
    ldr q4, [x0]
    dup v25.4s, v4.s[3]
    fsub v26.4s, v2.4s, v24.4s
    fmul v26.4s, v4.4s, v26.4s
    fadd v26.4s, v16.4s, v26.4s
    fcmgt v27.4s, v25.4s, v1.4s
    fcmlt v21.4s, v25.4s, v23.4s
    and v27.16b, v27.16b, v21.16b
    bsl v27.16b, v26.16b, v16.16b
    str q27, [x0]
.Lsolid_tail_skip:
    add x0, x0, #16
    sub x2, x2, #1
    b .Lsolid_tail
.Lsolid_ret:
    mov x0, x4
    ret
#if !defined(__APPLE__)
.size FO_SYM(futureox_asm_aarch64_shade_solid_normal_masked), .-FO_SYM(futureox_asm_aarch64_shade_solid_normal_masked)
.section .note.GNU-stack,"",%progbits
#endif
