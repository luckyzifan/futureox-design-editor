; Win64 leaf routine. RCX = gray/alpha bytes, RDX = straight RGBA bytes,
; R8 = full 16-pixel blocks. Only volatile registers are used.
; The C++ dispatcher checks AVX2 and OS YMM state and owns the tail.
.const
ALIGN 16
ga_channels BYTE 0,0,0,1,4,4,4,5,8,8,8,9,12,12,12,13
            BYTE 0,0,0,1,4,4,4,5,8,8,8,9,12,12,12,13

.code
futureox_win64_ga8_blocks PROC
    test r8, r8
    jz finished
    vmovdqu ymm2, YMMWORD PTR ga_channels
ALIGN 16
expand_rows:
    vpmovzxwd ymm0, XMMWORD PTR [rcx]
    vpmovzxwd ymm1, XMMWORD PTR [rcx+16]
    vpshufb ymm0, ymm0, ymm2
    vpshufb ymm1, ymm1, ymm2
    vmovdqu YMMWORD PTR [rdx], ymm0
    vmovdqu YMMWORD PTR [rdx+32], ymm1
    add rcx, 32
    add rdx, 64
    dec r8
    jnz expand_rows
    vzeroupper
finished:
    ret
futureox_win64_ga8_blocks ENDP
END
