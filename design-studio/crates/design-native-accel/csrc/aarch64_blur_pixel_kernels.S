// Hand-written AArch64 SIMD kernels for exact binary64 RGBA sliding box blur
// and exact premultiplied sRGB8 -> RGBA32F batch decoding.
//
// Two leaf routines mirror the Rust/C++ reference implementations bit-for-bit:
//   - futureox_asm_aarch64_box_blur_exact_rgba_interior: software-pipelined
//     2-pixel unrolled exact IEEE-754 binary64 sliding window overlapping four
//     fdiv.2d operations with fcvtl/fadd/fsub updates and fcvtn/stp q stores.
//   - futureox_asm_aarch64_premultiplied_srgb8_to_f32: 16-pixel/iteration ld4
//     deinterleave + exact division-free byte premultiply ((c*a + 128) + ((c*a + 128) >> 8)) >> 8
//     + byte-level zip1/zip2 re-interleave + exact compensated-multiply unorm8->f32
//     (0 udiv, 0 fdiv) + linear stp q stores.
//
// AAPCS64 contract: leaf functions clobber ONLY caller-saved registers
// (x0-x7, w3-w7, v0-v7, v16-v23, v28, v30-v31). Callee-saved registers
// (x18-x30, v8-v15) and the stack pointer are never touched.

#if defined(__APPLE__)
#define FO_SYM(name) _##name
#else
#define FO_SYM(name) name
#endif

.text
.p2align 4
.globl FO_SYM(futureox_asm_aarch64_box_blur_exact_rgba_interior)
#if !defined(__APPLE__)
.type FO_SYM(futureox_asm_aarch64_box_blur_exact_rgba_interior), %function
#endif
FO_SYM(futureox_asm_aarch64_box_blur_exact_rgba_interior):
    // x0 = entering (const float*), x1 = leaving (const float*),
    // x2 = dst (float*), x3 = count (RGBA pixels),
    // x4 = sum_inout (double[4]), d0 = denominator (double).
    cbz x3, .Lbox_done
    dup v2.2d, v0.d[0]
    ldp q0, q1, [x4]
.Lbox_loop2:
    cmp x3, #2
    b.lo .Lbox_tail
    fdiv v4.2d, v0.2d, v2.2d
    fdiv v5.2d, v1.2d, v2.2d
    ldp q16, q17, [x0], #32
    ldp q18, q19, [x1], #32
    fcvtl  v20.2d, v16.2s
    fcvtl2 v21.2d, v16.4s
    fcvtl  v22.2d, v18.2s
    fcvtl2 v23.2d, v18.4s
    fadd v0.2d, v0.2d, v20.2d
    fadd v1.2d, v1.2d, v21.2d
    fsub v0.2d, v0.2d, v22.2d
    fsub v1.2d, v1.2d, v23.2d
    fdiv v6.2d, v0.2d, v2.2d
    fdiv v7.2d, v1.2d, v2.2d
    fcvtl  v20.2d, v17.2s
    fcvtl2 v21.2d, v17.4s
    fcvtl  v22.2d, v19.2s
    fcvtl2 v23.2d, v19.4s
    fadd v0.2d, v0.2d, v20.2d
    fadd v1.2d, v1.2d, v21.2d
    fsub v0.2d, v0.2d, v22.2d
    fsub v1.2d, v1.2d, v23.2d
    fcvtn  v3.2s, v4.2d
    fcvtn2 v3.4s, v5.2d
    fcvtn  v16.2s, v6.2d
    fcvtn2 v16.4s, v7.2d
    stp q3, q16, [x2], #32
    sub x3, x3, #2
    b .Lbox_loop2
.Lbox_tail:
    cbz x3, .Lbox_store_sum
    fdiv v4.2d, v0.2d, v2.2d
    fdiv v5.2d, v1.2d, v2.2d
    ldr q16, [x0], #16
    ldr q18, [x1], #16
    fcvtl  v20.2d, v16.2s
    fcvtl2 v21.2d, v16.4s
    fcvtl  v22.2d, v18.2s
    fcvtl2 v23.2d, v18.4s
    fadd v0.2d, v0.2d, v20.2d
    fadd v1.2d, v1.2d, v21.2d
    fsub v0.2d, v0.2d, v22.2d
    fsub v1.2d, v1.2d, v23.2d
    fcvtn  v3.2s, v4.2d
    fcvtn2 v3.4s, v5.2d
    str q3, [x2], #16
.Lbox_store_sum:
    stp q0, q1, [x4]
.Lbox_done:
    ret
#if !defined(__APPLE__)
.size FO_SYM(futureox_asm_aarch64_box_blur_exact_rgba_interior), .-FO_SYM(futureox_asm_aarch64_box_blur_exact_rgba_interior)
#endif

.p2align 4
.globl FO_SYM(futureox_asm_aarch64_premultiplied_srgb8_to_f32)
#if !defined(__APPLE__)
.type FO_SYM(futureox_asm_aarch64_premultiplied_srgb8_to_f32), %function
#endif
FO_SYM(futureox_asm_aarch64_premultiplied_srgb8_to_f32):
    // x0 = src_rgba8 (const uint8_t*), x1 = dst_f32x4 (float*), x2 = pixel_count.
    cbz x2, .Lpm_done
    mov w3, #128
    dup v28.8h, w3
    // Compensated multiply constants: fl(x * R_LO + x * R_HI) === float(x)/255.0f
    // bit-for-bit for every byte 0..255.
    movz w3, #0x8081
    movk w3, #0x3b80, lsl #16
    fmov s30, w3
    dup v30.4s, v30.s[0]
    movz w4, #0xfeff
    movk w4, #0xaf7e, lsl #16
    fmov s31, w4
    dup v31.4s, v31.s[0]
.Lpm_loop16:
    cmp x2, #16
    b.lo .Lpm_tail
    ld4 {v0.16b, v1.16b, v2.16b, v3.16b}, [x0], #64

    // Exact byte premultiply: R = ((R * A + 128) + ((R * A + 128) >> 8)) >> 8.
    umull  v4.8h, v0.8b, v3.8b
    umull2 v5.8h, v0.16b, v3.16b
    add    v4.8h, v4.8h, v28.8h
    add    v5.8h, v5.8h, v28.8h
    ushr   v6.8h, v4.8h, #8
    ushr   v7.8h, v5.8h, #8
    add    v4.8h, v4.8h, v6.8h
    add    v5.8h, v5.8h, v7.8h
    shrn   v0.8b, v4.8h, #8
    shrn2  v0.16b, v5.8h, #8

    // G = premul(G, A).
    umull  v4.8h, v1.8b, v3.8b
    umull2 v5.8h, v1.16b, v3.16b
    add    v4.8h, v4.8h, v28.8h
    add    v5.8h, v5.8h, v28.8h
    ushr   v6.8h, v4.8h, #8
    ushr   v7.8h, v5.8h, #8
    add    v4.8h, v4.8h, v6.8h
    add    v5.8h, v5.8h, v7.8h
    shrn   v1.8b, v4.8h, #8
    shrn2  v1.16b, v5.8h, #8

    // B = premul(B, A).
    umull  v4.8h, v2.8b, v3.8b
    umull2 v5.8h, v2.16b, v3.16b
    add    v4.8h, v4.8h, v28.8h
    add    v5.8h, v5.8h, v28.8h
    ushr   v6.8h, v4.8h, #8
    ushr   v7.8h, v5.8h, #8
    add    v4.8h, v4.8h, v6.8h
    add    v5.8h, v5.8h, v7.8h
    shrn   v2.8b, v4.8h, #8
    shrn2  v2.16b, v5.8h, #8

    // Re-interleave R,G,B,A bytes -> 4 packed RGBA vectors (4 pixels each) in v4..v7,
    // avoiding 4-way st4 cracking on wide Apple Silicon / Neoverse store pipes.
    zip1 v16.16b, v0.16b, v1.16b
    zip2 v17.16b, v0.16b, v1.16b
    zip1 v18.16b, v2.16b, v3.16b
    zip2 v19.16b, v2.16b, v3.16b
    zip1 v4.8h,   v16.8h, v18.8h
    zip2 v5.8h,   v16.8h, v18.8h
    zip1 v6.8h,   v17.8h, v19.8h
    zip2 v7.8h,   v17.8h, v19.8h

    // Pixels 0..3.
    uxtl  v0.8h,  v4.8b
    uxtl2 v1.8h,  v4.16b
    uxtl  v16.4s, v0.4h
    uxtl2 v17.4s, v0.8h
    uxtl  v18.4s, v1.4h
    uxtl2 v19.4s, v1.8h
    ucvtf v16.4s, v16.4s
    ucvtf v17.4s, v17.4s
    ucvtf v18.4s, v18.4s
    ucvtf v19.4s, v19.4s
    fmul  v20.4s, v16.4s, v31.4s
    fmul  v21.4s, v17.4s, v31.4s
    fmul  v22.4s, v18.4s, v31.4s
    fmul  v23.4s, v19.4s, v31.4s
    fmla  v20.4s, v16.4s, v30.4s
    fmla  v21.4s, v17.4s, v30.4s
    fmla  v22.4s, v18.4s, v30.4s
    fmla  v23.4s, v19.4s, v30.4s
    stp   q20, q21, [x1], #32
    stp   q22, q23, [x1], #32

    // Pixels 4..7.
    uxtl  v0.8h,  v5.8b
    uxtl2 v1.8h,  v5.16b
    uxtl  v16.4s, v0.4h
    uxtl2 v17.4s, v0.8h
    uxtl  v18.4s, v1.4h
    uxtl2 v19.4s, v1.8h
    ucvtf v16.4s, v16.4s
    ucvtf v17.4s, v17.4s
    ucvtf v18.4s, v18.4s
    ucvtf v19.4s, v19.4s
    fmul  v20.4s, v16.4s, v31.4s
    fmul  v21.4s, v17.4s, v31.4s
    fmul  v22.4s, v18.4s, v31.4s
    fmul  v23.4s, v19.4s, v31.4s
    fmla  v20.4s, v16.4s, v30.4s
    fmla  v21.4s, v17.4s, v30.4s
    fmla  v22.4s, v18.4s, v30.4s
    fmla  v23.4s, v19.4s, v30.4s
    stp   q20, q21, [x1], #32
    stp   q22, q23, [x1], #32

    // Pixels 8..11.
    uxtl  v0.8h,  v6.8b
    uxtl2 v1.8h,  v6.16b
    uxtl  v16.4s, v0.4h
    uxtl2 v17.4s, v0.8h
    uxtl  v18.4s, v1.4h
    uxtl2 v19.4s, v1.8h
    ucvtf v16.4s, v16.4s
    ucvtf v17.4s, v17.4s
    ucvtf v18.4s, v18.4s
    ucvtf v19.4s, v19.4s
    fmul  v20.4s, v16.4s, v31.4s
    fmul  v21.4s, v17.4s, v31.4s
    fmul  v22.4s, v18.4s, v31.4s
    fmul  v23.4s, v19.4s, v31.4s
    fmla  v20.4s, v16.4s, v30.4s
    fmla  v21.4s, v17.4s, v30.4s
    fmla  v22.4s, v18.4s, v30.4s
    fmla  v23.4s, v19.4s, v30.4s
    stp   q20, q21, [x1], #32
    stp   q22, q23, [x1], #32

    // Pixels 12..15.
    uxtl  v0.8h,  v7.8b
    uxtl2 v1.8h,  v7.16b
    uxtl  v16.4s, v0.4h
    uxtl2 v17.4s, v0.8h
    uxtl  v18.4s, v1.4h
    uxtl2 v19.4s, v1.8h
    ucvtf v16.4s, v16.4s
    ucvtf v17.4s, v17.4s
    ucvtf v18.4s, v18.4s
    ucvtf v19.4s, v19.4s
    fmul  v20.4s, v16.4s, v31.4s
    fmul  v21.4s, v17.4s, v31.4s
    fmul  v22.4s, v18.4s, v31.4s
    fmul  v23.4s, v19.4s, v31.4s
    fmla  v20.4s, v16.4s, v30.4s
    fmla  v21.4s, v17.4s, v30.4s
    fmla  v22.4s, v18.4s, v30.4s
    fmla  v23.4s, v19.4s, v30.4s
    stp   q20, q21, [x1], #32
    stp   q22, q23, [x1], #32

    sub x2, x2, #16
    b .Lpm_loop16
.Lpm_tail:
    cbz x2, .Lpm_done
    ldrb w3, [x0], #1
    ldrb w4, [x0], #1
    ldrb w5, [x0], #1
    ldrb w6, [x0], #1

    // R_pm
    mul  w7, w3, w6
    add  w7, w7, #128
    add  w7, w7, w7, lsr #8
    lsr  w7, w7, #8
    ucvtf s0, w7
    fmul  s1, s0, s31
    fmadd s0, s0, s30, s1
    str   s0, [x1], #4

    // G_pm
    mul  w7, w4, w6
    add  w7, w7, #128
    add  w7, w7, w7, lsr #8
    lsr  w7, w7, #8
    ucvtf s0, w7
    fmul  s1, s0, s31
    fmadd s0, s0, s30, s1
    str   s0, [x1], #4

    // B_pm
    mul  w7, w5, w6
    add  w7, w7, #128
    add  w7, w7, w7, lsr #8
    lsr  w7, w7, #8
    ucvtf s0, w7
    fmul  s1, s0, s31
    fmadd s0, s0, s30, s1
    str   s0, [x1], #4

    // A
    ucvtf s0, w6
    fmul  s1, s0, s31
    fmadd s0, s0, s30, s1
    str   s0, [x1], #4

    sub x2, x2, #1
    b .Lpm_tail
.Lpm_done:
    ret

// -----------------------------------------------------------------------------
// int futureox_asm_aarch64_mipmap_byte_2x2(
//     const float* top, const float* bottom, float* dst, size_t pair_count)
// Two adjacent 2x2 byte-domain mipmap outputs per iteration. AA64 leaf:
// only caller-saved registers x0-x6 and v0-v7/v16-v31 are touched. Returns 0
// after writing pair_count pairs, or 1 before touching a non-finite input
// pair (the C++ caller then recomputes that image through the exact scalar
// fallback, preserving NaN/Inf/subnormal behavior bit-for-bit).
// -----------------------------------------------------------------------------
.p2align 4
.globl FO_SYM(futureox_asm_aarch64_mipmap_byte_2x2)
#if !defined(__APPLE__)
.type FO_SYM(futureox_asm_aarch64_mipmap_byte_2x2), %function
#endif
FO_SYM(futureox_asm_aarch64_mipmap_byte_2x2):
    // x0=top row, x1=bottom row, x2=dst, x3=output pair count.
    movi v24.16b, #0
    movz w5, #0
    movk w5, #0x3f80, lsl #16
    fmov s0, w5
    dup v25.4s, v0.s[0]
    movz w5, #0
    movk w5, #0x437f, lsl #16
    fmov s0, w5
    dup v26.4s, v0.s[0]
    movz w5, #0xfeff
    movk w5, #0xaf7e, lsl #16
    fmov s0, w5
    dup v27.4s, v0.s[0]
    movz w5, #0x8081
    movk w5, #0x3b80, lsl #16
    fmov s0, w5
    dup v28.4s, v0.s[0]
    movz w5, #0
    movk w5, #0x7f80, lsl #16
    fmov s0, w5
    dup v29.4s, v0.s[0]
    mov w6, w5
    movz w5, #0
    movk w5, #0x3e80, lsl #16
    fmov s0, w5
    dup v30.4s, v0.s[0]
    cbz x3, .Lmip_done
.Lmip_pair_loop:
    ldp q16, q17, [x0]
    ldp q18, q19, [x0, #32]
    add x0, x0, #64
    ldp q20, q21, [x1]
    ldp q22, q23, [x1, #32]
    add x1, x1, #64

    // Any input with exponent 0x7f800000 is NaN/Inf: fail before writing.
    and v1.16b, v16.16b, v29.16b
    mov v0.16b, v1.16b
    and v1.16b, v17.16b, v29.16b
    umax v0.4s, v0.4s, v1.4s
    and v1.16b, v18.16b, v29.16b
    umax v0.4s, v0.4s, v1.4s
    and v1.16b, v19.16b, v29.16b
    umax v0.4s, v0.4s, v1.4s
    and v1.16b, v20.16b, v29.16b
    umax v0.4s, v0.4s, v1.4s
    and v1.16b, v21.16b, v29.16b
    umax v0.4s, v0.4s, v1.4s
    and v1.16b, v22.16b, v29.16b
    umax v0.4s, v0.4s, v1.4s
    and v1.16b, v23.16b, v29.16b
    umax v0.4s, v0.4s, v1.4s
    umaxv s1, v0.4s
    fmov w5, s1
    cmp w5, w6
    b.hs .Lmip_fail

    // C++ v_clamp_unit (finite inputs), *255, round-to-nearest-even.
    fmax v16.4s, v16.4s, v24.4s
    fmin v16.4s, v16.4s, v25.4s
    fmul v16.4s, v16.4s, v26.4s
    frintn v16.4s, v16.4s
    fmax v17.4s, v17.4s, v24.4s
    fmin v17.4s, v17.4s, v25.4s
    fmul v17.4s, v17.4s, v26.4s
    frintn v17.4s, v17.4s
    fmax v18.4s, v18.4s, v24.4s
    fmin v18.4s, v18.4s, v25.4s
    fmul v18.4s, v18.4s, v26.4s
    frintn v18.4s, v18.4s
    fmax v19.4s, v19.4s, v24.4s
    fmin v19.4s, v19.4s, v25.4s
    fmul v19.4s, v19.4s, v26.4s
    frintn v19.4s, v19.4s
    fmax v20.4s, v20.4s, v24.4s
    fmin v20.4s, v20.4s, v25.4s
    fmul v20.4s, v20.4s, v26.4s
    frintn v20.4s, v20.4s
    fmax v21.4s, v21.4s, v24.4s
    fmin v21.4s, v21.4s, v25.4s
    fmul v21.4s, v21.4s, v26.4s
    frintn v21.4s, v21.4s
    fmax v22.4s, v22.4s, v24.4s
    fmin v22.4s, v22.4s, v25.4s
    fmul v22.4s, v22.4s, v26.4s
    frintn v22.4s, v22.4s
    fmax v23.4s, v23.4s, v24.4s
    fmin v23.4s, v23.4s, v25.4s
    fmul v23.4s, v23.4s, v26.4s
    frintn v23.4s, v23.4s

    // Output 0: ((top-left + top-right) + bottom-left) + bottom-right.
    fadd v0.4s, v16.4s, v17.4s
    fadd v0.4s, v0.4s, v20.4s
    fadd v0.4s, v0.4s, v21.4s
    fmul v0.4s, v0.4s, v30.4s
    frintn v0.4s, v0.4s
    // Output 1.
    fadd v1.4s, v18.4s, v19.4s
    fadd v1.4s, v1.4s, v22.4s
    fadd v1.4s, v1.4s, v23.4s
    fmul v1.4s, v1.4s, v30.4s
    frintn v1.4s, v1.4s

    // Exact unorm255: fl(x * r_lo + x * r_hi), preserve signed zero.
    // BSL uses the destination as the mask: v3 = (v0==0) ? v0 : fast.
    fmul v2.4s, v0.4s, v27.4s
    fmla v2.4s, v0.4s, v28.4s
    fcmeq v3.4s, v0.4s, #0.0
    bsl v3.16b, v0.16b, v2.16b
    fmul v4.4s, v1.4s, v27.4s
    fmla v4.4s, v1.4s, v28.4s
    fcmeq v5.4s, v1.4s, #0.0
    bsl v5.16b, v1.16b, v4.16b
    stp q3, q5, [x2], #32
    sub x3, x3, #1
    cbnz x3, .Lmip_pair_loop
.Lmip_done:
    mov w0, #0
    ret
.Lmip_fail:
    mov w0, #1
    ret
// -----------------------------------------------------------------------------
// int futureox_asm_aarch64_mipmap_linear_2x2(
//     const float* top, const float* bottom, float* dst, size_t pair_count)
// Two adjacent 2x2 linear-light mipmap outputs per iteration. Same leaf
// contract as the byte-domain kernel; each reduction starts from +0.0 and
// adds top-left, top-right, bottom-left, bottom-right in that exact order,
// then multiplies by 0.25f (exact power-of-two scale).
// -----------------------------------------------------------------------------
.p2align 4
.globl FO_SYM(futureox_asm_aarch64_mipmap_linear_2x2)
#if !defined(__APPLE__)
.type FO_SYM(futureox_asm_aarch64_mipmap_linear_2x2), %function
#endif
FO_SYM(futureox_asm_aarch64_mipmap_linear_2x2):
    movi v24.16b, #0
    movz w5, #0
    movk w5, #0x7f80, lsl #16
    fmov s0, w5
    dup v29.4s, v0.s[0]
    mov w6, w5
    movz w5, #0
    movk w5, #0x3e80, lsl #16
    fmov s0, w5
    dup v30.4s, v0.s[0]
    cbz x3, .Lmipl_done
.Lmipl_pair_loop:
    ldp q16, q17, [x0]
    ldp q18, q19, [x0, #32]
    add x0, x0, #64
    ldp q20, q21, [x1]
    ldp q22, q23, [x1, #32]
    add x1, x1, #64

    and v1.16b, v16.16b, v29.16b
    mov v0.16b, v1.16b
    and v1.16b, v17.16b, v29.16b
    umax v0.4s, v0.4s, v1.4s
    and v1.16b, v18.16b, v29.16b
    umax v0.4s, v0.4s, v1.4s
    and v1.16b, v19.16b, v29.16b
    umax v0.4s, v0.4s, v1.4s
    and v1.16b, v20.16b, v29.16b
    umax v0.4s, v0.4s, v1.4s
    and v1.16b, v21.16b, v29.16b
    umax v0.4s, v0.4s, v1.4s
    and v1.16b, v22.16b, v29.16b
    umax v0.4s, v0.4s, v1.4s
    and v1.16b, v23.16b, v29.16b
    umax v0.4s, v0.4s, v1.4s
    umaxv s1, v0.4s
    fmov w5, s1
    cmp w5, w6
    b.hs .Lmipl_fail

    fadd v0.4s, v24.4s, v16.4s
    fadd v0.4s, v0.4s, v17.4s
    fadd v0.4s, v0.4s, v20.4s
    fadd v0.4s, v0.4s, v21.4s
    fmul v0.4s, v0.4s, v30.4s
    fadd v1.4s, v24.4s, v18.4s
    fadd v1.4s, v1.4s, v19.4s
    fadd v1.4s, v1.4s, v22.4s
    fadd v1.4s, v1.4s, v23.4s
    fmul v1.4s, v1.4s, v30.4s
    stp q0, q1, [x2], #32
    sub x3, x3, #1
    cbnz x3, .Lmipl_pair_loop
.Lmipl_done:
    mov w0, #0
    ret
.Lmipl_fail:
    mov w0, #1
    ret
#if !defined(__APPLE__)
.size FO_SYM(futureox_asm_aarch64_mipmap_byte_2x2), .-FO_SYM(futureox_asm_aarch64_mipmap_byte_2x2)
.size FO_SYM(futureox_asm_aarch64_mipmap_linear_2x2), .-FO_SYM(futureox_asm_aarch64_mipmap_linear_2x2)
.size FO_SYM(futureox_asm_aarch64_premultiplied_srgb8_to_f32), .-FO_SYM(futureox_asm_aarch64_premultiplied_srgb8_to_f32)
.section .note.GNU-stack,"",%progbits
#endif
