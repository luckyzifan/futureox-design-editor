// Hand-written AArch64 SIMD kernels for futureox-design-native-accel.
// Two leaf routines mirror the C/C++ implementations bit-for-bit:
//   - futureox_asm_aarch64_rgba8_is_fully_opaque: exact RGBA alpha scan.
//   - futureox_asm_aarch64_unorm8_to_f32: exact float(u8) / 255.0f conversion.
// AAPCS64 leaf functions clobber only caller-saved registers (x0-x7, w3,
// v0-v6, v16-v19, v30/v31). No stack or literal-pool access is required.

#if defined(__APPLE__)
#define FO_SYM(name) _##name
#else
#define FO_SYM(name) name
#endif

.text
.p2align 4
.globl FO_SYM(futureox_asm_aarch64_rgba8_is_fully_opaque)
#if !defined(__APPLE__)
.type FO_SYM(futureox_asm_aarch64_rgba8_is_fully_opaque), %function
#endif
FO_SYM(futureox_asm_aarch64_rgba8_is_fully_opaque):
    // x0 = rgba, x1 = byte_len. Returns int32 1 iff len % 4 == 0 and alpha==0xFF.
    tst x1, #3
    b.ne .Lopaque_no
    mov x2, #0
    mov w3, #255
    dup v0.16b, w3
.Lopaque_vec256_loop:
    sub x4, x1, x2
    cmp x4, #256
    b.lo .Lopaque_vec_loop
    add x5, x0, x2
    ld4 {v1.16b, v2.16b, v3.16b, v4.16b}, [x5]
    mov v5.16b, v4.16b
    add x6, x5, #64
    ld4 {v1.16b, v2.16b, v3.16b, v4.16b}, [x6]
    and v5.16b, v5.16b, v4.16b
    add x6, x5, #128
    ld4 {v1.16b, v2.16b, v3.16b, v4.16b}, [x6]
    and v5.16b, v5.16b, v4.16b
    add x6, x5, #192
    ld4 {v1.16b, v2.16b, v3.16b, v4.16b}, [x6]
    and v5.16b, v5.16b, v4.16b
    cmeq v5.16b, v5.16b, v0.16b
    uminv b5, v5.16b
    umov w4, v5.b[0]
    cmp w4, #255
    b.ne .Lopaque_no
    add x2, x2, #256
    b .Lopaque_vec256_loop
.Lopaque_vec_loop:
    sub x4, x1, x2
    cmp x4, #64
    b.lo .Lopaque_tail
    add x5, x0, x2
    ld4 {v1.16b, v2.16b, v3.16b, v4.16b}, [x5]
    cmeq v4.16b, v4.16b, v0.16b
    uminv b4, v4.16b
    umov w4, v4.b[0]
    cmp w4, #255
    b.ne .Lopaque_no
    add x2, x2, #64
    b .Lopaque_vec_loop
.Lopaque_tail:
    cmp x2, x1
    b.hs .Lopaque_yes
    add x5, x0, x2
    ldrb w4, [x5, #3]
    cmp w4, #255
    b.ne .Lopaque_no
    add x2, x2, #4
    b .Lopaque_tail
.Lopaque_no:
    mov w0, #0
    ret
.Lopaque_yes:
    mov w0, #1
    ret
#if !defined(__APPLE__)
.size FO_SYM(futureox_asm_aarch64_rgba8_is_fully_opaque), .-FO_SYM(futureox_asm_aarch64_rgba8_is_fully_opaque)
#endif

.p2align 4
.globl FO_SYM(futureox_asm_aarch64_unorm8_to_f32)
#if !defined(__APPLE__)
.type FO_SYM(futureox_asm_aarch64_unorm8_to_f32), %function
#endif
FO_SYM(futureox_asm_aarch64_unorm8_to_f32):
    // x0 = src u8*, x1 = dst float*, x2 = count. Writes exact f32(src)/255.0f
    // via a compensated multiply: fl(x*r_lo + x*r_hi) is bit-identical to
    // IEEE division for every byte value 0..255 (exhaustively verified), while
    // replacing four vector fdivs per 16 values with fmul/fmla pairs.
    cbz x2, .Lunorm_done
    movz w3, #0x8081
    movk w3, #0x3b80, lsl #16
    fmov s30, w3
    dup v30.4s, v30.s[0]
    movz w4, #0xfeff
    movk w4, #0xaf7e, lsl #16
    fmov s31, w4
    dup v31.4s, v31.s[0]
    mov x4, #0
.Lunorm_vec_loop:
    sub x5, x2, x4
    cmp x5, #16
    b.lo .Lunorm_tail
    add x6, x0, x4
    ld1 {v0.16b}, [x6]
    uxtl v1.8h, v0.8b
    uxtl2 v2.8h, v0.16b
    uxtl v3.4s, v1.4h
    uxtl2 v4.4s, v1.8h
    uxtl v5.4s, v2.4h
    uxtl2 v6.4s, v2.8h
    ucvtf v3.4s, v3.4s
    ucvtf v4.4s, v4.4s
    ucvtf v5.4s, v5.4s
    ucvtf v6.4s, v6.4s
    fmul v16.4s, v3.4s, v31.4s
    fmul v17.4s, v4.4s, v31.4s
    fmul v18.4s, v5.4s, v31.4s
    fmul v19.4s, v6.4s, v31.4s
    fmla v16.4s, v3.4s, v30.4s
    fmla v17.4s, v4.4s, v30.4s
    fmla v18.4s, v5.4s, v30.4s
    fmla v19.4s, v6.4s, v30.4s
    add x7, x1, x4, lsl #2
    str q16, [x7], #16
    str q17, [x7], #16
    str q18, [x7], #16
    str q19, [x7], #16
    add x4, x4, #16
    b .Lunorm_vec_loop
.Lunorm_tail:
    cmp x4, x2
    b.hs .Lunorm_done
    add x6, x0, x4
    ldrb w3, [x6]
    ucvtf s0, w3
    fmul s1, s0, s31
    fmadd s0, s0, s30, s1
    add x7, x1, x4, lsl #2
    str s0, [x7]
    add x4, x4, #1
    b .Lunorm_tail
.Lunorm_done:
    ret
#if !defined(__APPLE__)
.size FO_SYM(futureox_asm_aarch64_unorm8_to_f32), .-FO_SYM(futureox_asm_aarch64_unorm8_to_f32)
.section .note.GNU-stack,"",%progbits
#endif
