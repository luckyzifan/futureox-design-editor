// Hand-written AArch64 NEON byte-diff leaf helpers for futureox-design-native-accel.
// These are used by gpu_buffer_simd.cpp's exact dirty-span comparison:
//   - futureox_asm_aarch64_first_mismatch(a, b, len) -> first differing index, or len.
//   - futureox_asm_aarch64_last_mismatch_end(a, b, first, end) -> one-past-last differing index in [first,end].
// AAPCS64 leaf functions: only caller-saved x0-x17 and v0-v7 are touched.

#if defined(__APPLE__)
#define FO_SYM(name) _##name
#else
#define FO_SYM(name) name
#endif

.text
.p2align 4
.globl FO_SYM(futureox_asm_aarch64_first_mismatch)
#if !defined(__APPLE__)
.type FO_SYM(futureox_asm_aarch64_first_mismatch), %function
#endif
FO_SYM(futureox_asm_aarch64_first_mismatch):
    mov x3, #0
    cmp x2, #64
    b.lo .Lfirst_16
.Lfirst_64:
    add x4, x0, x3
    add x5, x1, x3
    ld1 {v0.16b, v1.16b, v2.16b, v3.16b}, [x4]
    ld1 {v4.16b, v5.16b, v6.16b, v7.16b}, [x5]
    eor v0.16b, v0.16b, v4.16b
    eor v1.16b, v1.16b, v5.16b
    eor v2.16b, v2.16b, v6.16b
    eor v3.16b, v3.16b, v7.16b
    orr v4.16b, v0.16b, v1.16b
    orr v5.16b, v2.16b, v3.16b
    orr v4.16b, v4.16b, v5.16b
    umaxv b5, v4.16b
    umov w4, v5.b[0]
    cbnz w4, .Lfirst_found64
    add x3, x3, #64
    sub x4, x2, x3
    cmp x4, #64
    b.hs .Lfirst_64
.Lfirst_16:
    sub x4, x2, x3
    cmp x4, #16
    b.lo .Lfirst_tail
    add x5, x0, x3
    add x6, x1, x3
    ld1 {v0.16b}, [x5]
    ld1 {v1.16b}, [x6]
    eor v0.16b, v0.16b, v1.16b
    umaxv b1, v0.16b
    umov w5, v1.b[0]
    cbnz w5, .Lfirst_found16
    add x3, x3, #16
    b .Lfirst_16
.Lfirst_found16:
    add x7, x3, #16
    b .Lfirst_scan
.Lfirst_found64:
    add x7, x3, #64
.Lfirst_scan:
    add x5, x0, x3
    add x6, x1, x3
.Lfirst_scan_loop:
    cmp x3, x7
    b.hs .Lfirst_after_scan
    ldrb w4, [x5], #1
    ldrb w8, [x6], #1
    cmp w4, w8
    b.ne .Lfirst_return
    add x3, x3, #1
    b .Lfirst_scan_loop
.Lfirst_after_scan:
    mov x3, x7
    b .Lfirst_16
.Lfirst_tail:
    cmp x3, x2
    b.hs .Lfirst_return
    add x5, x0, x3
    add x6, x1, x3
    ldrb w4, [x5]
    ldrb w8, [x6]
    cmp w4, w8
    b.ne .Lfirst_return
    add x3, x3, #1
    b .Lfirst_tail
.Lfirst_return:
    mov x0, x3
    ret
#if !defined(__APPLE__)
.size FO_SYM(futureox_asm_aarch64_first_mismatch), .-FO_SYM(futureox_asm_aarch64_first_mismatch)
#endif

.p2align 4
.globl FO_SYM(futureox_asm_aarch64_last_mismatch_end)
#if !defined(__APPLE__)
.type FO_SYM(futureox_asm_aarch64_last_mismatch_end), %function
#endif
FO_SYM(futureox_asm_aarch64_last_mismatch_end):
    // x0=a, x1=b, x2=first, x3=end. Returns the exclusive end after trimming.
    mov x4, x3
.Llast_64:
    sub x5, x4, x2
    cmp x5, #64
    b.lo .Llast_16
    sub x6, x4, #64
    add x7, x0, x6
    add x8, x1, x6
    ld1 {v0.16b, v1.16b, v2.16b, v3.16b}, [x7]
    ld1 {v4.16b, v5.16b, v6.16b, v7.16b}, [x8]
    eor v0.16b, v0.16b, v4.16b
    eor v1.16b, v1.16b, v5.16b
    eor v2.16b, v2.16b, v6.16b
    eor v3.16b, v3.16b, v7.16b
    orr v4.16b, v0.16b, v1.16b
    orr v5.16b, v2.16b, v3.16b
    orr v4.16b, v4.16b, v5.16b
    umaxv b5, v4.16b
    umov w7, v5.b[0]
    cbnz w7, .Llast_found
    mov x4, x6
    b .Llast_64
.Llast_16:
    sub x5, x4, x2
    cmp x5, #16
    b.lo .Llast_tail
    sub x6, x4, #16
    add x7, x0, x6
    add x8, x1, x6
    ld1 {v0.16b}, [x7]
    ld1 {v1.16b}, [x8]
    eor v0.16b, v0.16b, v1.16b
    umaxv b2, v0.16b
    umov w7, v2.b[0]
    cbnz w7, .Llast_found
    mov x4, x6
    b .Llast_16
.Llast_found:
    // x6 is the mismatching block start, x4 the current exclusive end.
    mov x7, x4
.Llast_scan_loop:
    cmp x7, x6
    b.ls .Llast_return_x7
    sub x9, x7, #1
    add x10, x0, x9
    add x11, x1, x9
    ldrb w12, [x10]
    ldrb w13, [x11]
    cmp w12, w13
    b.ne .Llast_return_x7
    mov x7, x9
    b .Llast_scan_loop
.Llast_return_x7:
    mov x0, x7
    ret
.Llast_tail:
    cmp x4, x2
    b.ls .Llast_return_end
    sub x9, x4, #1
    add x10, x0, x9
    add x11, x1, x9
    ldrb w12, [x10]
    ldrb w13, [x11]
    cmp w12, w13
    b.ne .Llast_return_end
    mov x4, x9
    b .Llast_tail
.Llast_return_end:
    mov x0, x4
    ret
#if !defined(__APPLE__)
.size FO_SYM(futureox_asm_aarch64_last_mismatch_end), .-FO_SYM(futureox_asm_aarch64_last_mismatch_end)
.section .note.GNU-stack,"",%progbits
#endif
