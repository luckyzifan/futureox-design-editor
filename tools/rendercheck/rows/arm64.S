// Apple arm64 ABI. n % 4 == 0. No callee-saved registers clobbered.
.text
.p2align 4
.globl _by_asm
_by_asm:
    cbz x2, Ldone
    movi v30.4s, #0
    fmov v31.4s, #1.0
    mov w9, #255
    dup v29.4s, w9
    ucvtf v29.4s, v29.4s
.p2align 4
Lnext:
    ld4 {v0.4s, v1.4s, v2.4s, v3.4s}, [x0], #64
    fcmeq v16.4s, v3.4s, v31.4s
    uminv s16, v16.4s
    fmov w9, s16
    cbnz w9, Lpack
    fcmeq v16.4s, v3.4s, #0.0
    bsl v16.16b, v31.16b, v3.16b
    fdiv v0.4s, v0.4s, v16.4s
    fdiv v1.4s, v1.4s, v16.4s
    fdiv v2.4s, v2.4s, v16.4s
Lpack:
    fmax v3.4s, v3.4s, v30.4s
    fmax v0.4s, v0.4s, v30.4s
    fmax v1.4s, v1.4s, v30.4s
    fmax v2.4s, v2.4s, v30.4s
    fmin v3.4s, v3.4s, v31.4s
    fmin v0.4s, v0.4s, v31.4s
    fmin v1.4s, v1.4s, v31.4s
    fmin v2.4s, v2.4s, v31.4s
    fmul v3.4s, v3.4s, v29.4s
    fmul v0.4s, v0.4s, v29.4s
    fmul v1.4s, v1.4s, v29.4s
    fmul v2.4s, v2.4s, v29.4s
    fcvtau v3.4s, v3.4s
    fcvtau v0.4s, v0.4s
    fcvtau v1.4s, v1.4s
    fcvtau v2.4s, v2.4s
    cmeq v16.4s, v3.4s, #0
    shl v1.4s, v1.4s, #8
    shl v2.4s, v2.4s, #16
    shl v3.4s, v3.4s, #24
    orr v0.16b, v0.16b, v1.16b
    orr v2.16b, v2.16b, v3.16b
    orr v0.16b, v0.16b, v2.16b
    bic v0.16b, v0.16b, v16.16b
    str q0, [x1], #16
    subs x2, x2, #4
    b.ne Lnext
Ldone:
    ret
