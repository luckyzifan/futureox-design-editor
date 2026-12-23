// Hand-written AArch64 SIMD PNG row-expansion kernels for
// futureox-design-native-accel. Each leaf processes whole 16-pixel vectors and
// returns the number of pixels converted; the C++ wrapper finishes any
// remaining scalar tail with the identical byte pattern.
//
// AAPCS64 leaf functions clobber only caller-saved x0-x5 and v0-v3/v16.
// Memory accesses use ld1/ld2/ld3 and st4, which tolerate 1-byte alignment.

#if defined(__APPLE__)
#define FO_SYM(name) _##name
#else
#define FO_SYM(name) name
#endif

.text
.p2align 4
.globl FO_SYM(futureox_asm_aarch64_expand_rgb8_to_rgba8)
#if !defined(__APPLE__)
.type FO_SYM(futureox_asm_aarch64_expand_rgb8_to_rgba8), %function
#endif
FO_SYM(futureox_asm_aarch64_expand_rgb8_to_rgba8):
    // x0 = RGB8 src, x1 = RGBA8 dst, x2 = pixel count. Returns processed pixels.
    mov x3, x0
    mov x4, x1
    mov x5, x2
    movi v3.16b, #255
.Lrgb_loop:
    cmp x5, #16
    b.lo .Lrgb_done
    ld3 {v0.16b, v1.16b, v2.16b}, [x3]
    st4 {v0.16b, v1.16b, v2.16b, v3.16b}, [x4]
    add x3, x3, #48
    add x4, x4, #64
    sub x5, x5, #16
    b .Lrgb_loop
.Lrgb_done:
    sub x0, x2, x5
    ret
#if !defined(__APPLE__)
.size FO_SYM(futureox_asm_aarch64_expand_rgb8_to_rgba8), .-FO_SYM(futureox_asm_aarch64_expand_rgb8_to_rgba8)
#endif

.p2align 4
.globl FO_SYM(futureox_asm_aarch64_expand_ga8_to_rgba8)
#if !defined(__APPLE__)
.type FO_SYM(futureox_asm_aarch64_expand_ga8_to_rgba8), %function
#endif
FO_SYM(futureox_asm_aarch64_expand_ga8_to_rgba8):
    // x0 = GrayscaleAlpha8 src, x1 = RGBA8 dst, x2 = pixel count.
    mov x3, x0
    mov x4, x1
    mov x5, x2
.Lga_loop:
    cmp x5, #16
    b.lo .Lga_done
    ld2 {v0.16b, v1.16b}, [x3]
    mov v3.16b, v1.16b
    mov v2.16b, v0.16b
    mov v1.16b, v0.16b
    st4 {v0.16b, v1.16b, v2.16b, v3.16b}, [x4]
    add x3, x3, #32
    add x4, x4, #64
    sub x5, x5, #16
    b .Lga_loop
.Lga_done:
    sub x0, x2, x5
    ret
#if !defined(__APPLE__)
.size FO_SYM(futureox_asm_aarch64_expand_ga8_to_rgba8), .-FO_SYM(futureox_asm_aarch64_expand_ga8_to_rgba8)
#endif

.p2align 4
.globl FO_SYM(futureox_asm_aarch64_expand_gray8_to_rgba8)
#if !defined(__APPLE__)
.type FO_SYM(futureox_asm_aarch64_expand_gray8_to_rgba8), %function
#endif
FO_SYM(futureox_asm_aarch64_expand_gray8_to_rgba8):
    // x0 = Grayscale8 src, x1 = RGBA8 dst, x2 = pixel count.
    mov x3, x0
    mov x4, x1
    mov x5, x2
    movi v3.16b, #255
.Lgray_loop:
    cmp x5, #16
    b.lo .Lgray_done
    ld1 {v0.16b}, [x3]
    mov v1.16b, v0.16b
    mov v2.16b, v0.16b
    st4 {v0.16b, v1.16b, v2.16b, v3.16b}, [x4]
    add x3, x3, #16
    add x4, x4, #64
    sub x5, x5, #16
    b .Lgray_loop
.Lgray_done:
    sub x0, x2, x5
    ret
#if !defined(__APPLE__)
.size FO_SYM(futureox_asm_aarch64_expand_gray8_to_rgba8), .-FO_SYM(futureox_asm_aarch64_expand_gray8_to_rgba8)
#endif

.p2align 4
.globl FO_SYM(futureox_asm_aarch64_u16be_to_native)
#if !defined(__APPLE__)
.type FO_SYM(futureox_asm_aarch64_u16be_to_native), %function
#endif
FO_SYM(futureox_asm_aarch64_u16be_to_native):
    // x0 = BE16 bytes, x1 = native u16 dst, x2 = sample count.
    mov x3, x0
    mov x4, x1
    mov x5, x2
.Lswap_loop:
    cmp x5, #8
    b.lo .Lswap_done
    ld1 {v0.16b}, [x3]
    rev16 v0.16b, v0.16b
    st1 {v0.16b}, [x4]
    add x3, x3, #16
    add x4, x4, #16
    sub x5, x5, #8
    b .Lswap_loop
.Lswap_done:
    sub x0, x2, x5
    ret
#if !defined(__APPLE__)
.size FO_SYM(futureox_asm_aarch64_u16be_to_native), .-FO_SYM(futureox_asm_aarch64_u16be_to_native)
#endif

.p2align 4
.globl FO_SYM(futureox_asm_aarch64_expand_rgba8_to_rgba16be)
#if !defined(__APPLE__)
.type FO_SYM(futureox_asm_aarch64_expand_rgba8_to_rgba16be), %function
#endif
FO_SYM(futureox_asm_aarch64_expand_rgba8_to_rgba16be):
    // x0 = RGBA8 bytes, x1 = RGBA16BE bytes, x2 = source byte count.
    mov x3, x0
    mov x4, x1
    mov x5, x2
.Lexpand16_loop:
    cmp x5, #16
    b.lo .Lexpand16_done
    ld1 {v0.16b}, [x3]
    zip1 v1.16b, v0.16b, v0.16b
    zip2 v2.16b, v0.16b, v0.16b
    st1 {v1.16b, v2.16b}, [x4]
    add x3, x3, #16
    add x4, x4, #32
    sub x5, x5, #16
    b .Lexpand16_loop
.Lexpand16_done:
    sub x0, x2, x5
    ret
#if !defined(__APPLE__)
.size FO_SYM(futureox_asm_aarch64_expand_rgba8_to_rgba16be), .-FO_SYM(futureox_asm_aarch64_expand_rgba8_to_rgba16be)
.section .note.GNU-stack,"",%progbits
#endif
