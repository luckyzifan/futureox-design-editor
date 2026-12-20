// Hand-written AArch64 NEON/FP assembly kernels for Phase-2 native acceleration
// (`futureox-design-native-accel`).
//
// Strict AAPCS64 leaf routines: zero stack frame, clobbers only caller-saved
// GPRs (x0-x15; never touches x18) and caller-saved SIMD registers
// (v0-v7, v16-v31; never touches callee-saved v8-v15).
//
//   - futureox_asm_aarch64_affine_transform_points_f64: 4-point ld2/st2 exact f64 affine.
//   - futureox_asm_aarch64_affine_bounds_f64: 4-point ld2 exact f64 affine + fminnm/fmaxnm hull.
//   - futureox_asm_aarch64_premultiplied_srgb8_batch: 16-pixel ld4/st4 integer premul + exact /255.
//   - futureox_asm_aarch64_transpose_gather_alpha_4x4: cache-blocked 2x4 GPR alpha pack gather.
//   - futureox_asm_aarch64_transpose_scatter_alpha_4x4: cache-blocked 2x4 ldp/str alpha scatter.
//   - futureox_asm_aarch64_transpose_gather_rgba_4x4: 4x4 ldp/stp cache-blocked RGBA gather.
//   - futureox_asm_aarch64_transpose_scatter_rgba_4x4: 4x4 ldp/stp cache-blocked RGBA scatter.

#if defined(__APPLE__)
#define FO_SYM(name) _##name
#else
#define FO_SYM(name) name
#endif

.text

// -----------------------------------------------------------------------------
// void futureox_asm_aarch64_affine_transform_points_f64(
//     const double* src_xy, double* dst_xy, size_t count, const double m[6])
// Exact (m0*x + m2*y) + m4 and (m1*x + m3*y) + m5 (no FMA contraction).
// Safe for in-place (src_xy == dst_xy).
// -----------------------------------------------------------------------------
.p2align 4
.globl FO_SYM(futureox_asm_aarch64_affine_transform_points_f64)
#if !defined(__APPLE__)
.type FO_SYM(futureox_asm_aarch64_affine_transform_points_f64), %function
#endif
FO_SYM(futureox_asm_aarch64_affine_transform_points_f64):
    cbz x2, .Laff_done
    ldr d0, [x3, #0]
    ldr d1, [x3, #8]
    ldr d2, [x3, #16]
    ldr d3, [x3, #24]
    ldr d16, [x3, #32]
    ldr d17, [x3, #40]
    dup v0.2d, v0.d[0]
    dup v1.2d, v1.d[0]
    dup v2.2d, v2.d[0]
    dup v3.2d, v3.d[0]
    dup v16.2d, v16.d[0]
    dup v17.2d, v17.d[0]
.Laff_vec4:
    cmp x2, #4
    b.lo .Laff_vec2
    ld2 {v4.2d, v5.2d}, [x0], #32
    ld2 {v6.2d, v7.2d}, [x0], #32
    fmul v18.2d, v0.2d, v4.2d
    fmul v19.2d, v2.2d, v5.2d
    fmul v20.2d, v1.2d, v4.2d
    fmul v21.2d, v3.2d, v5.2d
    fmul v22.2d, v0.2d, v6.2d
    fmul v23.2d, v2.2d, v7.2d
    fmul v24.2d, v1.2d, v6.2d
    fmul v25.2d, v3.2d, v7.2d
    fadd v18.2d, v18.2d, v19.2d
    fadd v20.2d, v20.2d, v21.2d
    fadd v22.2d, v22.2d, v23.2d
    fadd v24.2d, v24.2d, v25.2d
    fadd v18.2d, v18.2d, v16.2d
    fadd v19.2d, v20.2d, v17.2d
    fadd v22.2d, v22.2d, v16.2d
    fadd v23.2d, v24.2d, v17.2d
    st2 {v18.2d, v19.2d}, [x1], #32
    st2 {v22.2d, v23.2d}, [x1], #32
    sub x2, x2, #4
    b .Laff_vec4
.Laff_vec2:
    cmp x2, #2
    b.lo .Laff_tail
    ld2 {v4.2d, v5.2d}, [x0], #32
    fmul v18.2d, v0.2d, v4.2d
    fmul v19.2d, v2.2d, v5.2d
    fmul v20.2d, v1.2d, v4.2d
    fmul v21.2d, v3.2d, v5.2d
    fadd v18.2d, v18.2d, v19.2d
    fadd v20.2d, v20.2d, v21.2d
    fadd v18.2d, v18.2d, v16.2d
    fadd v19.2d, v20.2d, v17.2d
    st2 {v18.2d, v19.2d}, [x1], #32
    sub x2, x2, #2
.Laff_tail:
    cbz x2, .Laff_done
    ldp d4, d5, [x0]
    fmul d18, d0, d4
    fmul d19, d2, d5
    fmul d20, d1, d4
    fmul d21, d3, d5
    fadd d18, d18, d19
    fadd d20, d20, d21
    fadd d18, d18, d16
    fadd d20, d20, d17
    stp d18, d20, [x1]
.Laff_done:
    ret
#if !defined(__APPLE__)
.size FO_SYM(futureox_asm_aarch64_affine_transform_points_f64), .-FO_SYM(futureox_asm_aarch64_affine_transform_points_f64)
#endif

// -----------------------------------------------------------------------------
// void futureox_asm_aarch64_affine_bounds_f64(
//     const double* src_xy, size_t count, const double m[6], double out_bounds[4])
// Fused affine transform + IEEE-754 minNum/maxNum hull (exact match to Rust f64::min/max).
// -----------------------------------------------------------------------------
.p2align 4
.globl FO_SYM(futureox_asm_aarch64_affine_bounds_f64)
#if !defined(__APPLE__)
.type FO_SYM(futureox_asm_aarch64_affine_bounds_f64), %function
#endif
FO_SYM(futureox_asm_aarch64_affine_bounds_f64):
    movz x4, #0x7ff0, lsl #48
    movz x5, #0xfff0, lsl #48
    dup v26.2d, x4
    dup v27.2d, x4
    dup v28.2d, x5
    dup v29.2d, x5
    cbz x1, .Lbnd_store
    ldr d0, [x2, #0]
    ldr d1, [x2, #8]
    ldr d2, [x2, #16]
    ldr d3, [x2, #24]
    ldr d16, [x2, #32]
    ldr d17, [x2, #40]
    dup v0.2d, v0.d[0]
    dup v1.2d, v1.d[0]
    dup v2.2d, v2.d[0]
    dup v3.2d, v3.d[0]
    dup v16.2d, v16.d[0]
    dup v17.2d, v17.d[0]
.Lbnd_vec4:
    cmp x1, #4
    b.lo .Lbnd_vec2
    ld2 {v4.2d, v5.2d}, [x0], #32
    ld2 {v6.2d, v7.2d}, [x0], #32
    fmul v18.2d, v0.2d, v4.2d
    fmul v19.2d, v2.2d, v5.2d
    fmul v20.2d, v1.2d, v4.2d
    fmul v21.2d, v3.2d, v5.2d
    fmul v22.2d, v0.2d, v6.2d
    fmul v23.2d, v2.2d, v7.2d
    fmul v24.2d, v1.2d, v6.2d
    fmul v25.2d, v3.2d, v7.2d
    fadd v18.2d, v18.2d, v19.2d
    fadd v20.2d, v20.2d, v21.2d
    fadd v22.2d, v22.2d, v23.2d
    fadd v24.2d, v24.2d, v25.2d
    fadd v18.2d, v18.2d, v16.2d
    fadd v20.2d, v20.2d, v17.2d
    fadd v22.2d, v22.2d, v16.2d
    fadd v24.2d, v24.2d, v17.2d
    fminnm v26.2d, v26.2d, v18.2d
    fminnm v27.2d, v27.2d, v20.2d
    fmaxnm v28.2d, v28.2d, v18.2d
    fmaxnm v29.2d, v29.2d, v20.2d
    fminnm v26.2d, v26.2d, v22.2d
    fminnm v27.2d, v27.2d, v24.2d
    fmaxnm v28.2d, v28.2d, v22.2d
    fmaxnm v29.2d, v29.2d, v24.2d
    sub x1, x1, #4
    b .Lbnd_vec4
.Lbnd_vec2:
    cmp x1, #2
    b.lo .Lbnd_reduce
    ld2 {v4.2d, v5.2d}, [x0], #32
    fmul v18.2d, v0.2d, v4.2d
    fmul v19.2d, v2.2d, v5.2d
    fmul v20.2d, v1.2d, v4.2d
    fmul v21.2d, v3.2d, v5.2d
    fadd v18.2d, v18.2d, v19.2d
    fadd v20.2d, v20.2d, v21.2d
    fadd v18.2d, v18.2d, v16.2d
    fadd v20.2d, v20.2d, v17.2d
    fminnm v26.2d, v26.2d, v18.2d
    fminnm v27.2d, v27.2d, v20.2d
    fmaxnm v28.2d, v28.2d, v18.2d
    fmaxnm v29.2d, v29.2d, v20.2d
    sub x1, x1, #2
.Lbnd_reduce:
    fminnmp d26, v26.2d
    fminnmp d27, v27.2d
    fmaxnmp d28, v28.2d
    fmaxnmp d29, v29.2d
    cbz x1, .Lbnd_store
    ldp d4, d5, [x0]
    fmul d18, d0, d4
    fmul d19, d2, d5
    fmul d20, d1, d4
    fmul d21, d3, d5
    fadd d18, d18, d19
    fadd d20, d20, d21
    fadd d18, d18, d16
    fadd d20, d20, d17
    fminnm d26, d26, d18
    fminnm d27, d27, d20
    fmaxnm d28, d28, d18
    fmaxnm d29, d29, d20
.Lbnd_store:
    stp d26, d27, [x3, #0]
    stp d28, d29, [x3, #16]
    ret
#if !defined(__APPLE__)
.size FO_SYM(futureox_asm_aarch64_affine_bounds_f64), .-FO_SYM(futureox_asm_aarch64_affine_bounds_f64)
#endif

// -----------------------------------------------------------------------------
// void futureox_asm_aarch64_premultiplied_srgb8_batch(
//     const uint8_t* src_rgba8, float* dst_f32x4, size_t pixel_count)
// Exact integer premul ((c*a + 127) / 255) == ((t + (t>>8) + 1) >> 8)
// followed by exact compensated multiply fl(x*r_lo + x*r_hi) == f32(x)/255.0f.
// Processes 16 RGBA8 pixels per loop iteration via ld4 / st4.
// -----------------------------------------------------------------------------
.p2align 4
.globl FO_SYM(futureox_asm_aarch64_premultiplied_srgb8_batch)
#if !defined(__APPLE__)
.type FO_SYM(futureox_asm_aarch64_premultiplied_srgb8_batch), %function
#endif
FO_SYM(futureox_asm_aarch64_premultiplied_srgb8_batch):
    cbz x2, .Lsrgb_done
    mov w3, #127
    dup v28.8h, w3
    mov w3, #1
    dup v29.8h, w3
    // r_hi = 1.0f / 255.0f = 0x3b808081, r_lo = -2.319175824e-10 = 0xaf7efeff
    movz w3, #0x8081
    movk w3, #0x3b80, lsl #16
    fmov s30, w3
    dup v30.4s, v30.s[0]
    movz w4, #0xfeff
    movk w4, #0xaf7e, lsl #16
    fmov s31, w4
    dup v31.4s, v31.s[0]
.Lsrgb_vec16:
    cmp x2, #16
    b.lo .Lsrgb_tail
    ld4 {v0.16b, v1.16b, v2.16b, v3.16b}, [x0], #64

    // Exact integer premultiply R (v0), G (v1), B (v2) by A (v3).
    umull v4.8h, v0.8b, v3.8b
    umull2 v5.8h, v0.16b, v3.16b
    add v4.8h, v4.8h, v28.8h
    add v5.8h, v5.8h, v28.8h
    usra v4.8h, v4.8h, #8
    usra v5.8h, v5.8h, #8
    add v4.8h, v4.8h, v29.8h
    add v5.8h, v5.8h, v29.8h
    shrn v0.8b, v4.8h, #8
    shrn2 v0.16b, v5.8h, #8

    umull v4.8h, v1.8b, v3.8b
    umull2 v5.8h, v1.16b, v3.16b
    add v4.8h, v4.8h, v28.8h
    add v5.8h, v5.8h, v28.8h
    usra v4.8h, v4.8h, #8
    usra v5.8h, v5.8h, #8
    add v4.8h, v4.8h, v29.8h
    add v5.8h, v5.8h, v29.8h
    shrn v1.8b, v4.8h, #8
    shrn2 v1.16b, v5.8h, #8

    umull v4.8h, v2.8b, v3.8b
    umull2 v5.8h, v2.16b, v3.16b
    add v4.8h, v4.8h, v28.8h
    add v5.8h, v5.8h, v28.8h
    usra v4.8h, v4.8h, #8
    usra v5.8h, v5.8h, #8
    add v4.8h, v4.8h, v29.8h
    add v5.8h, v5.8h, v29.8h
    shrn v2.8b, v4.8h, #8
    shrn2 v2.16b, v5.8h, #8

    // Convert low 8 pixels (0..3 and 4..7) to exact f32x4 and interleave via st4.
    uxtl v4.8h, v0.8b
    uxtl v5.8h, v1.8b
    uxtl v6.8h, v2.8b
    uxtl v7.8h, v3.8b

    // Pixels 0..3
    uxtl v16.4s, v4.4h
    uxtl v17.4s, v5.4h
    uxtl v18.4s, v6.4h
    uxtl v19.4s, v7.4h
    ucvtf v16.4s, v16.4s
    ucvtf v17.4s, v17.4s
    ucvtf v18.4s, v18.4s
    ucvtf v19.4s, v19.4s
    fmul v20.4s, v16.4s, v31.4s
    fmul v21.4s, v17.4s, v31.4s
    fmul v22.4s, v18.4s, v31.4s
    fmul v23.4s, v19.4s, v31.4s
    fmla v20.4s, v16.4s, v30.4s
    fmla v21.4s, v17.4s, v30.4s
    fmla v22.4s, v18.4s, v30.4s
    fmla v23.4s, v19.4s, v30.4s
    st4 {v20.4s, v21.4s, v22.4s, v23.4s}, [x1], #64

    // Pixels 4..7
    uxtl2 v16.4s, v4.8h
    uxtl2 v17.4s, v5.8h
    uxtl2 v18.4s, v6.8h
    uxtl2 v19.4s, v7.8h
    ucvtf v16.4s, v16.4s
    ucvtf v17.4s, v17.4s
    ucvtf v18.4s, v18.4s
    ucvtf v19.4s, v19.4s
    fmul v20.4s, v16.4s, v31.4s
    fmul v21.4s, v17.4s, v31.4s
    fmul v22.4s, v18.4s, v31.4s
    fmul v23.4s, v19.4s, v31.4s
    fmla v20.4s, v16.4s, v30.4s
    fmla v21.4s, v17.4s, v30.4s
    fmla v22.4s, v18.4s, v30.4s
    fmla v23.4s, v19.4s, v30.4s
    st4 {v20.4s, v21.4s, v22.4s, v23.4s}, [x1], #64

    // Convert high 8 pixels (8..11 and 12..15).
    uxtl2 v4.8h, v0.16b
    uxtl2 v5.8h, v1.16b
    uxtl2 v6.8h, v2.16b
    uxtl2 v7.8h, v3.16b

    // Pixels 8..11
    uxtl v16.4s, v4.4h
    uxtl v17.4s, v5.4h
    uxtl v18.4s, v6.4h
    uxtl v19.4s, v7.4h
    ucvtf v16.4s, v16.4s
    ucvtf v17.4s, v17.4s
    ucvtf v18.4s, v18.4s
    ucvtf v19.4s, v19.4s
    fmul v20.4s, v16.4s, v31.4s
    fmul v21.4s, v17.4s, v31.4s
    fmul v22.4s, v18.4s, v31.4s
    fmul v23.4s, v19.4s, v31.4s
    fmla v20.4s, v16.4s, v30.4s
    fmla v21.4s, v17.4s, v30.4s
    fmla v22.4s, v18.4s, v30.4s
    fmla v23.4s, v19.4s, v30.4s
    st4 {v20.4s, v21.4s, v22.4s, v23.4s}, [x1], #64

    // Pixels 12..15
    uxtl2 v16.4s, v4.8h
    uxtl2 v17.4s, v5.8h
    uxtl2 v18.4s, v6.8h
    uxtl2 v19.4s, v7.8h
    ucvtf v16.4s, v16.4s
    ucvtf v17.4s, v17.4s
    ucvtf v18.4s, v18.4s
    ucvtf v19.4s, v19.4s
    fmul v20.4s, v16.4s, v31.4s
    fmul v21.4s, v17.4s, v31.4s
    fmul v22.4s, v18.4s, v31.4s
    fmul v23.4s, v19.4s, v31.4s
    fmla v20.4s, v16.4s, v30.4s
    fmla v21.4s, v17.4s, v30.4s
    fmla v22.4s, v18.4s, v30.4s
    fmla v23.4s, v19.4s, v30.4s
    st4 {v20.4s, v21.4s, v22.4s, v23.4s}, [x1], #64

    sub x2, x2, #16
    b .Lsrgb_vec16
.Lsrgb_tail:
    cbz x2, .Lsrgb_done
    ldrb w3, [x0, #0]
    ldrb w4, [x0, #1]
    ldrb w5, [x0, #2]
    ldrb w6, [x0, #3]
    add x0, x0, #4
    mul w3, w3, w6
    add w3, w3, #127
    add w7, w3, w3, lsr #8
    add w7, w7, #1
    lsr w3, w7, #8
    mul w4, w4, w6
    add w4, w4, #127
    add w7, w4, w4, lsr #8
    add w7, w7, #1
    lsr w4, w7, #8
    mul w5, w5, w6
    add w5, w5, #127
    add w7, w5, w5, lsr #8
    add w7, w7, #1
    lsr w5, w7, #8
    ins v16.s[0], w3
    ins v16.s[1], w4
    ins v16.s[2], w5
    ins v16.s[3], w6
    ucvtf v16.4s, v16.4s
    fmul v20.4s, v16.4s, v31.4s
    fmla v20.4s, v16.4s, v30.4s
    str q20, [x1], #16
    sub x2, x2, #1
    b .Lsrgb_tail
.Lsrgb_done:
    ret
#if !defined(__APPLE__)
.size FO_SYM(futureox_asm_aarch64_premultiplied_srgb8_batch), .-FO_SYM(futureox_asm_aarch64_premultiplied_srgb8_batch)
#endif

// -----------------------------------------------------------------------------
// void futureox_asm_aarch64_transpose_gather_alpha_4x4(
//     const float* src_rgba, size_t src_stride_bytes,
//     float* dst_col_major, size_t dst_col_stride_bytes, size_t height)
// Extracts alpha ([3]) from 4 adjacent RGBA columns x 2 rows per iteration
// in the integer pipeline (avoiding wasted ld4 RGB deinterleave and cross-domain
// transfers), packing pairs into 64-bit contiguous column stores.
// -----------------------------------------------------------------------------
.p2align 4
.globl FO_SYM(futureox_asm_aarch64_transpose_gather_alpha_4x4)
#if !defined(__APPLE__)
.type FO_SYM(futureox_asm_aarch64_transpose_gather_alpha_4x4), %function
#endif
FO_SYM(futureox_asm_aarch64_transpose_gather_alpha_4x4):
    // x0 = src_rgba, x1 = src_stride_bytes, x2 = dst_col0, x3 = dst_col_stride_bytes, x4 = height
    add x5, x2, x3
    add x6, x5, x3
    add x7, x6, x3
.Lga4_loop:
    cmp x4, #2
    b.lo .Lga4_tail
    add x8, x0, x1
    ldr w9, [x0, #12]
    ldr w10, [x0, #28]
    ldr w11, [x0, #44]
    ldr w12, [x0, #60]
    ldr w13, [x8, #12]
    ldr w14, [x8, #28]
    ldr w15, [x8, #44]
    orr x9, x9, x13, lsl #32
    ldr w13, [x8, #60]
    orr x10, x10, x14, lsl #32
    orr x11, x11, x15, lsl #32
    orr x12, x12, x13, lsl #32
    add x0, x8, x1
    str x9, [x2], #8
    str x10, [x5], #8
    str x11, [x6], #8
    str x12, [x7], #8
    sub x4, x4, #2
    b .Lga4_loop
.Lga4_tail:
    cbz x4, .Lga4_done
    ldr w9, [x0, #12]
    ldr w10, [x0, #28]
    ldr w11, [x0, #44]
    ldr w12, [x0, #60]
    str w9, [x2]
    str w10, [x5]
    str w11, [x6]
    str w12, [x7]
.Lga4_done:
    ret
#if !defined(__APPLE__)
.size FO_SYM(futureox_asm_aarch64_transpose_gather_alpha_4x4), .-FO_SYM(futureox_asm_aarch64_transpose_gather_alpha_4x4)
#endif

// -----------------------------------------------------------------------------
// void futureox_asm_aarch64_transpose_scatter_alpha_4x4(
//     const float* src_col_major, size_t src_col_stride_bytes,
//     float* dst_rgba, size_t dst_stride_bytes, size_t height)
// Scatters 4 column-major alpha columns back into dst_rgba[row][c].a using
// paired integer loads (ldp w) and row-grouped stores with zero SIMD-to-GPR
// transfers and without disturbing RGB channels.
// -----------------------------------------------------------------------------
.p2align 4
.globl FO_SYM(futureox_asm_aarch64_transpose_scatter_alpha_4x4)
#if !defined(__APPLE__)
.type FO_SYM(futureox_asm_aarch64_transpose_scatter_alpha_4x4), %function
#endif
FO_SYM(futureox_asm_aarch64_transpose_scatter_alpha_4x4):
    // x0 = src_col0, x1 = src_col_stride_bytes, x2 = dst_rgba, x3 = dst_stride_bytes, x4 = height
    add x5, x0, x1
    add x6, x5, x1
    add x7, x6, x1
.Lsa4_loop:
    cmp x4, #2
    b.lo .Lsa4_tail
    add x8, x2, x3
    ldp w9, w10, [x0], #8
    ldp w11, w12, [x5], #8
    ldp w13, w14, [x6], #8
    ldr x15, [x7], #8
    str w9, [x2, #12]
    str w11, [x2, #28]
    str w13, [x2, #44]
    str w15, [x2, #60]
    lsr x15, x15, #32
    str w10, [x8, #12]
    str w12, [x8, #28]
    str w14, [x8, #44]
    str w15, [x8, #60]
    add x2, x8, x3
    sub x4, x4, #2
    b .Lsa4_loop
.Lsa4_tail:
    cbz x4, .Lsa4_done
    ldr w9, [x0]
    ldr w10, [x5]
    ldr w11, [x6]
    ldr w12, [x7]
    str w9, [x2, #12]
    str w10, [x2, #28]
    str w11, [x2, #44]
    str w12, [x2, #60]
.Lsa4_done:
    ret
#if !defined(__APPLE__)
.size FO_SYM(futureox_asm_aarch64_transpose_scatter_alpha_4x4), .-FO_SYM(futureox_asm_aarch64_transpose_scatter_alpha_4x4)
#endif

// -----------------------------------------------------------------------------
// void futureox_asm_aarch64_transpose_gather_rgba_4x4(
//     const float* src_rgba, size_t src_stride_bytes,
//     float* dst_col_major, size_t dst_col_stride_bytes, size_t height)
// Cache-blocked 4x4 RGBA pixel transpose using ldp/stp q pairs (256B per tile).
// -----------------------------------------------------------------------------
.p2align 4
.globl FO_SYM(futureox_asm_aarch64_transpose_gather_rgba_4x4)
#if !defined(__APPLE__)
.type FO_SYM(futureox_asm_aarch64_transpose_gather_rgba_4x4), %function
#endif
FO_SYM(futureox_asm_aarch64_transpose_gather_rgba_4x4):
    add x5, x2, x3
    add x6, x5, x3
    add x7, x6, x3
.Lgr4_loop:
    cmp x4, #4
    b.lo .Lgr4_tail
    add x8, x0, x1
    add x9, x8, x1
    add x10, x9, x1
    // Row 0 -> v0..v3, Row 1 -> v4..v7, Row 2 -> v16..v19, Row 3 -> v20..v23
    ldp q0, q1, [x0, #0]
    ldp q2, q3, [x0, #32]
    ldp q4, q5, [x8, #0]
    ldp q6, q7, [x8, #32]
    ldp q16, q17, [x9, #0]
    ldp q18, q19, [x9, #32]
    ldp q20, q21, [x10, #0]
    ldp q22, q23, [x10, #32]
    add x0, x10, x1
    // Store 4 consecutive rows into each of the 4 columns via paired stp.
    stp q0, q4, [x2, #0]
    stp q16, q20, [x2, #32]
    add x2, x2, #64
    stp q1, q5, [x5, #0]
    stp q17, q21, [x5, #32]
    add x5, x5, #64
    stp q2, q6, [x6, #0]
    stp q18, q22, [x6, #32]
    add x6, x6, #64
    stp q3, q7, [x7, #0]
    stp q19, q23, [x7, #32]
    add x7, x7, #64
    sub x4, x4, #4
    b .Lgr4_loop
.Lgr4_tail:
    cbz x4, .Lgr4_done
    ldp q0, q1, [x0, #0]
    ldp q2, q3, [x0, #32]
    add x0, x0, x1
    str q0, [x2], #16
    str q1, [x5], #16
    str q2, [x6], #16
    str q3, [x7], #16
    sub x4, x4, #1
    b .Lgr4_tail
.Lgr4_done:
    ret
#if !defined(__APPLE__)
.size FO_SYM(futureox_asm_aarch64_transpose_gather_rgba_4x4), .-FO_SYM(futureox_asm_aarch64_transpose_gather_rgba_4x4)
#endif

// -----------------------------------------------------------------------------
// void futureox_asm_aarch64_transpose_scatter_rgba_4x4(
//     const float* src_col_major, size_t src_col_stride_bytes,
//     float* dst_rgba, size_t dst_stride_bytes, size_t height)
// Cache-blocked 4x4 RGBA scatter back to row-major surface via ldp/stp q pairs.
// -----------------------------------------------------------------------------
.p2align 4
.globl FO_SYM(futureox_asm_aarch64_transpose_scatter_rgba_4x4)
#if !defined(__APPLE__)
.type FO_SYM(futureox_asm_aarch64_transpose_scatter_rgba_4x4), %function
#endif
FO_SYM(futureox_asm_aarch64_transpose_scatter_rgba_4x4):
    add x5, x0, x1
    add x6, x5, x1
    add x7, x6, x1
.Lsr4_loop:
    cmp x4, #4
    b.lo .Lsr4_tail
    // Col 0 -> v0,v4,v16,v20; Col 1 -> v1,v5,v17,v21; Col 2 -> v2,v6,v18,v22; Col 3 -> v3,v7,v19,v23
    ldp q0, q4, [x0, #0]
    ldp q16, q20, [x0, #32]
    add x0, x0, #64
    ldp q1, q5, [x5, #0]
    ldp q17, q21, [x5, #32]
    add x5, x5, #64
    ldp q2, q6, [x6, #0]
    ldp q18, q22, [x6, #32]
    add x6, x6, #64
    ldp q3, q7, [x7, #0]
    ldp q19, q23, [x7, #32]
    add x7, x7, #64
    add x8, x2, x3
    add x9, x8, x3
    add x10, x9, x3
    stp q0, q1, [x2, #0]
    stp q2, q3, [x2, #32]
    stp q4, q5, [x8, #0]
    stp q6, q7, [x8, #32]
    stp q16, q17, [x9, #0]
    stp q18, q19, [x9, #32]
    stp q20, q21, [x10, #0]
    stp q22, q23, [x10, #32]
    add x2, x10, x3
    sub x4, x4, #4
    b .Lsr4_loop
.Lsr4_tail:
    cbz x4, .Lsr4_done
    ldr q0, [x0], #16
    ldr q1, [x5], #16
    ldr q2, [x6], #16
    ldr q3, [x7], #16
    stp q0, q1, [x2, #0]
    stp q2, q3, [x2, #32]
    add x2, x2, x3
    sub x4, x4, #1
    b .Lsr4_tail
.Lsr4_done:
    ret
#if !defined(__APPLE__)
.size FO_SYM(futureox_asm_aarch64_transpose_scatter_rgba_4x4), .-FO_SYM(futureox_asm_aarch64_transpose_scatter_rgba_4x4)
.section .note.GNU-stack,"",%progbits
#endif
