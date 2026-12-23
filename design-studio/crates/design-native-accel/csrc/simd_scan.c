#include "cpu_features.h"
#include <stddef.h>
#include <stdint.h>

/*
 * Memory/alignment contract:
 * - Public buffer pointers are `uint8_t *` and may carry only 1-byte
 *   alignment. x86 paths use `_mm*_loadu_*`/`_mm*_storeu_*`; AArch64 paths use
 *   `vld1q_u8`/`vst*q_u8`, which tolerate natural element alignment. No
 *   16/32-byte caller alignment precondition is imposed.
 * - Local scratch buffers used by vector stores are explicitly aligned.
 */
_Static_assert(sizeof(uint32_t) == 4, "Base64 accumulator requires 32-bit uint32_t");

#if defined(FUTUREOX_HAVE_AARCH64_ASM)
int32_t futureox_asm_aarch64_rgba8_is_fully_opaque(const uint8_t *rgba, size_t byte_len);
#endif

#if defined(__aarch64__) || defined(_M_ARM64)
#if defined(_MSC_VER) && !defined(__clang__) && defined(_M_ARM64)
#include <arm64_neon.h>
#else
#include <arm_neon.h>
#endif
#define FUTUREOX_HAVE_NEON 1
#elif defined(__x86_64__) || defined(_M_X64)
#include <emmintrin.h>
#define FUTUREOX_HAVE_SSE2 1
#if defined(__GNUC__) || defined(__clang__) || defined(_MSC_VER)
#include <immintrin.h>
#define FUTUREOX_HAVE_AVX2_DISPATCH 1
#endif
#endif

static const uint8_t FUTUREOX_B64_ENCODE_TABLE[65] =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

#if defined(FUTUREOX_HAVE_SSE2)
static inline unsigned futureox_scan_ctz32(uint32_t value) {
#if defined(__GNUC__) || defined(__clang__)
    return (unsigned)__builtin_ctz(value);
#else
    unsigned count = 0u;
    while ((value & 1u) == 0u) {
        value >>= 1u;
        ++count;
    }
    return count;
#endif
}
#endif

#if defined(FUTUREOX_HAVE_NEON)
static inline unsigned futureox_neon_first_nonzero_byte(uint8x16_t v) {
#if defined(__GNUC__) || defined(__clang__)
    const uint64_t lo = vgetq_lane_u64(vreinterpretq_u64_u8(v), 0);
    if (lo != 0u) {
        return (unsigned)__builtin_ctzll(lo) >> 3u;
    }
    const uint64_t hi = vgetq_lane_u64(vreinterpretq_u64_u8(v), 1);
    return 8u + ((unsigned)__builtin_ctzll(hi) >> 3u);
#else
    uint8_t bytes[16];
    vst1q_u8(bytes, v);
    for (unsigned i = 0u; i < 16u; ++i) {
        if (bytes[i] != 0u) {
            return i;
        }
    }
    return 16u;
#endif
}
#endif

#if defined(FUTUREOX_HAVE_NEON)
/* 64-byte decode tables (index 0..127): 0..63 map to sextets, 0xFF invalid. */
static const uint8_t FUTUREOX_B64_DECODE_LO[64] = {
    0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF,
    0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF,
    0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x3E, 0xFF, 0xFF, 0xFF, 0x3F,
    0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3A, 0x3B, 0x3C, 0x3D, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF
};
static const uint8_t FUTUREOX_B64_DECODE_HI[64] = {
    0xFF, 0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x0E,
    0x0F, 0x10, 0x11, 0x12, 0x13, 0x14, 0x15, 0x16, 0x17, 0x18, 0x19, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF,
    0xFF, 0x1A, 0x1B, 0x1C, 0x1D, 0x1E, 0x1F, 0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28,
    0x29, 0x2A, 0x2B, 0x2C, 0x2D, 0x2E, 0x2F, 0x30, 0x31, 0x32, 0x33, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF
};
#endif

#if defined(FUTUREOX_HAVE_AVX2_DISPATCH) || defined(FUTUREOX_HAVE_NEON)
/*
 * Nibble classification tables for PSHUFB/TBL validation paths.
 * hi_mask has one bit per high-nibble class; lo_mask has the union of classes
 * whose low nibble is valid. `hi_mask & lo_mask != 0` iff byte is alphabet.
 */
static const uint8_t FUTUREOX_B64_HI_NIBBLE[16] = {
    0x00, 0x00, 0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00
};
static const uint8_t FUTUREOX_B64_LO_NIBBLE[16] = {
    0x2A, 0x3E, 0x3E, 0x3E, 0x3E, 0x3E, 0x3E, 0x3E, 0x3E, 0x3E, 0x3C, 0x15, 0x14, 0x14, 0x14, 0x15
};
#endif
#if defined(__clang__)
#define FUTUREOX_SCAN_TARGET_AVX2 __attribute__((target("avx2")))
#define FUTUREOX_SCAN_TARGET_SSSE3 __attribute__((target("ssse3")))
#define FUTUREOX_SCAN_TARGET_AVX512 __attribute__((target("avx512f,evex512")))
#elif defined(__GNUC__)
#define FUTUREOX_SCAN_TARGET_AVX2 __attribute__((target("avx2")))
#define FUTUREOX_SCAN_TARGET_SSSE3 __attribute__((target("ssse3")))
#define FUTUREOX_SCAN_TARGET_AVX512 __attribute__((target("avx512f")))
#else
#define FUTUREOX_SCAN_TARGET_AVX2
#define FUTUREOX_SCAN_TARGET_SSSE3
#define FUTUREOX_SCAN_TARGET_AVX512
#endif

#if defined(FUTUREOX_HAVE_AVX2_DISPATCH)
/* roll adds the per-high-nibble ASCII -> sextet offset; '+' needs +3 extra. */
static const uint8_t FUTUREOX_B64_ROLL_NIBBLE[16] = {
    0x00, 0x00, 0x10, 0x04, 0xBF, 0xBF, 0xB9, 0xB9, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00
};
#endif

#if defined(FUTUREOX_HAVE_AVX2_DISPATCH)
static inline int cpu_has_avx2(void) {
    return (futureox_cpu_features() & FUTUREOX_CPU_X86_AVX2) != 0u;
}

static inline int cpu_has_ssse3(void) {
    return (futureox_cpu_features() & FUTUREOX_CPU_X86_SSSE3) != 0u;
}

static inline int cpu_has_avx512f(void) {
    return (futureox_cpu_features() & FUTUREOX_CPU_X86_AVX512F) != 0u;
}
#endif

static inline int is_plain_json_ascii(uint8_t b) {
    return b >= 0x20u && b < 0x80u && b != (uint8_t)'"' && b != (uint8_t)'\\';
}

static inline int is_json_whitespace(uint8_t b) {
    return b == (uint8_t)' ' || b == (uint8_t)'\t' || b == (uint8_t)'\n' || b == (uint8_t)'\r';
}

static inline int base64_sextet(uint8_t c) {
    if (c >= 'A' && c <= 'Z') return (int)(c - 'A');
    if (c >= 'a' && c <= 'z') return (int)(c - 'a') + 26;
    if (c >= '0' && c <= '9') return (int)(c - '0') + 52;
    if (c == '+') return 62;
    if (c == '/') return 63;
    return -1;
}

#if defined(FUTUREOX_HAVE_AVX2_DISPATCH)
FUTUREOX_SCAN_TARGET_AVX2
static size_t json_plain_ascii_prefix_avx2(const uint8_t *buf, size_t len) {
    size_t i = 0;
    const __m256i v_quote = _mm256_set1_epi8('"');
    const __m256i v_slash = _mm256_set1_epi8('\\');
    const __m256i v_ctrl_bias = _mm256_set1_epi8((char)0x80);
    const __m256i v_min_biased = _mm256_set1_epi8((char)(0x20 - 0x80));
    while (i + 32 <= len) {
        __m256i chunk = _mm256_loadu_si256((const __m256i *)(buf + i));
        int hi_mask = _mm256_movemask_epi8(chunk);
        __m256i biased = _mm256_xor_si256(chunk, v_ctrl_bias);
        __m256i ctrl = _mm256_cmpgt_epi8(v_min_biased, biased);
        __m256i special = _mm256_or_si256(
            _mm256_cmpeq_epi8(chunk, v_quote),
            _mm256_cmpeq_epi8(chunk, v_slash)
        );
        int bad_mask = hi_mask | _mm256_movemask_epi8(_mm256_or_si256(ctrl, special));
        if (bad_mask != 0) {
            return i + futureox_scan_ctz32((uint32_t)bad_mask);
        }
        i += 32;
    }
    while (i < len && is_plain_json_ascii(buf[i])) {
        i++;
    }
    return i;
}

FUTUREOX_SCAN_TARGET_AVX2
static size_t json_whitespace_prefix_avx2(const uint8_t *buf, size_t len) {
    size_t i = 0;
    const __m256i v_space = _mm256_set1_epi8(' ');
    const __m256i v_tab = _mm256_set1_epi8('\t');
    const __m256i v_lf = _mm256_set1_epi8('\n');
    const __m256i v_cr = _mm256_set1_epi8('\r');
    while (i + 32 <= len) {
        const __m256i chunk = _mm256_loadu_si256((const __m256i *)(buf + i));
        const __m256i ws = _mm256_or_si256(
            _mm256_or_si256(_mm256_cmpeq_epi8(chunk, v_space), _mm256_cmpeq_epi8(chunk, v_tab)),
            _mm256_or_si256(_mm256_cmpeq_epi8(chunk, v_lf), _mm256_cmpeq_epi8(chunk, v_cr)));
        const uint32_t ws_mask = (uint32_t)_mm256_movemask_epi8(ws);
        if (ws_mask != 0xFFFFFFFFu) {
            return i + futureox_scan_ctz32(~ws_mask);
        }
        i += 32;
    }
    while (i < len && is_json_whitespace(buf[i])) {
        i++;
    }
    return i;
}

FUTUREOX_SCAN_TARGET_AVX2
static int64_t base64_body_valid_avx2(const uint8_t *buf, size_t body) {
    const __m128i hi_lut128 = _mm_loadu_si128((const __m128i *)FUTUREOX_B64_HI_NIBBLE);
    const __m128i lo_lut128 = _mm_loadu_si128((const __m128i *)FUTUREOX_B64_LO_NIBBLE);
    const __m256i hi_lut = _mm256_broadcastsi128_si256(hi_lut128);
    const __m256i lo_lut = _mm256_broadcastsi128_si256(lo_lut128);
    const __m256i zero = _mm256_setzero_si256();
    const __m256i mask0f = _mm256_set1_epi8(0x0F);
    size_t i = 0;
    while (i + 32 <= body) {
        __m256i v = _mm256_loadu_si256((const __m256i *)(buf + i));
        __m256i hi = _mm256_and_si256(_mm256_srli_epi32(v, 4), mask0f);
        __m256i lo = _mm256_and_si256(v, mask0f);
        __m256i valid = _mm256_and_si256(
            _mm256_shuffle_epi8(hi_lut, hi),
            _mm256_shuffle_epi8(lo_lut, lo));
        if ((uint32_t)_mm256_movemask_epi8(_mm256_cmpeq_epi8(valid, zero)) != 0u) {
            return -1;
        }
        i += 32;
    }
    return (int64_t)i;
}

FUTUREOX_SCAN_TARGET_SSSE3
static int64_t base64_body_valid_ssse3(const uint8_t *buf, size_t body) {
    const __m128i hi_lut = _mm_loadu_si128((const __m128i *)FUTUREOX_B64_HI_NIBBLE);
    const __m128i lo_lut = _mm_loadu_si128((const __m128i *)FUTUREOX_B64_LO_NIBBLE);
    const __m128i zero = _mm_setzero_si128();
    const __m128i mask0f = _mm_set1_epi8(0x0F);
    size_t i = 0;
    while (i + 16 <= body) {
        __m128i v = _mm_loadu_si128((const __m128i *)(buf + i));
        __m128i hi = _mm_and_si128(_mm_srli_epi32(v, 4), mask0f);
        __m128i lo = _mm_and_si128(v, mask0f);
        __m128i valid = _mm_and_si128(
            _mm_shuffle_epi8(hi_lut, hi),
            _mm_shuffle_epi8(lo_lut, lo));
        if (_mm_movemask_epi8(_mm_cmpeq_epi8(valid, zero)) != 0) {
            return -1;
        }
        i += 16;
    }
    return (int64_t)i;
}

FUTUREOX_SCAN_TARGET_AVX2
static int64_t base64_decode_quads_avx2(
    const uint8_t *src,
    size_t quads_bytes,
    uint8_t *dst,
    size_t *out_written
) {
    size_t i = 0;
    size_t out = 0;
    const __m128i hi_lut128 = _mm_loadu_si128((const __m128i *)FUTUREOX_B64_HI_NIBBLE);
    const __m128i lo_lut128 = _mm_loadu_si128((const __m128i *)FUTUREOX_B64_LO_NIBBLE);
    const __m128i roll_lut128 = _mm_loadu_si128((const __m128i *)FUTUREOX_B64_ROLL_NIBBLE);
    const __m256i hi_lut = _mm256_broadcastsi128_si256(hi_lut128);
    const __m256i lo_lut = _mm256_broadcastsi128_si256(lo_lut128);
    const __m256i roll_lut = _mm256_broadcastsi128_si256(roll_lut128);
    const __m256i zero = _mm256_setzero_si256();
    const __m256i mask0f = _mm256_set1_epi8(0x0F);
    const __m256i v_plus = _mm256_set1_epi8('+');
    const __m256i v_three = _mm256_set1_epi8(3);
    const __m256i madd1 = _mm256_set1_epi32(0x01400140);
    const __m256i madd2 = _mm256_set1_epi32(0x00011000);
    const __m256i pack_shuf = _mm256_setr_epi8(
        2, 1, 0, 6, 5, 4, 10, 9, 8, 14, 13, 12, -1, -1, -1, -1,
        2, 1, 0, 6, 5, 4, 10, 9, 8, 14, 13, 12, -1, -1, -1, -1);
    const __m256i pack_perm = _mm256_setr_epi32(0, 1, 2, 4, 5, 6, 3, 7);
    while (i + 32 <= quads_bytes) {
        __m256i v = _mm256_loadu_si256((const __m256i *)(src + i));
        __m256i hi = _mm256_and_si256(_mm256_srli_epi32(v, 4), mask0f);
        __m256i lo = _mm256_and_si256(v, mask0f);
        __m256i valid = _mm256_and_si256(
            _mm256_shuffle_epi8(hi_lut, hi),
            _mm256_shuffle_epi8(lo_lut, lo));
        if ((uint32_t)_mm256_movemask_epi8(_mm256_cmpeq_epi8(valid, zero)) != 0u) {
            return -1;
        }
        __m256i roll = _mm256_shuffle_epi8(roll_lut, hi);
        __m256i plus = _mm256_and_si256(_mm256_cmpeq_epi8(v, v_plus), v_three);
        __m256i s = _mm256_add_epi8(_mm256_add_epi8(v, roll), plus);
        __m256i p16 = _mm256_maddubs_epi16(s, madd1);
        __m256i acc = _mm256_madd_epi16(p16, madd2);
        __m256i shuf = _mm256_shuffle_epi8(acc, pack_shuf);
        __m256i packed = _mm256_permutevar8x32_epi32(shuf, pack_perm);
        _mm_storeu_si128((__m128i *)(dst + out), _mm256_castsi256_si128(packed));
        _mm_storel_epi64(
            (__m128i *)(dst + out + 16),
            _mm256_extracti128_si256(packed, 1));
        i += 32;
        out += 24;
    }
    *out_written = out;
    return (int64_t)i;
}

FUTUREOX_SCAN_TARGET_SSSE3
static int64_t base64_decode_quads_ssse3(
    const uint8_t *src,
    size_t quads_bytes,
    uint8_t *dst,
    size_t *out_written
) {
    size_t i = 0;
    size_t out = 0;
    const __m128i hi_lut = _mm_loadu_si128((const __m128i *)FUTUREOX_B64_HI_NIBBLE);
    const __m128i lo_lut = _mm_loadu_si128((const __m128i *)FUTUREOX_B64_LO_NIBBLE);
    const __m128i roll_lut = _mm_loadu_si128((const __m128i *)FUTUREOX_B64_ROLL_NIBBLE);
    const __m128i zero = _mm_setzero_si128();
    const __m128i mask0f = _mm_set1_epi8(0x0F);
    const __m128i v_plus = _mm_set1_epi8('+');
    const __m128i v_three = _mm_set1_epi8(3);
    const __m128i madd1 = _mm_set1_epi32(0x01400140);
    const __m128i madd2 = _mm_set1_epi32(0x00011000);
    const __m128i pack_shuf = _mm_setr_epi8(
        2, 1, 0, 6, 5, 4, 10, 9, 8, 14, 13, 12, -1, -1, -1, -1);
    while (i + 16 <= quads_bytes) {
        __m128i v = _mm_loadu_si128((const __m128i *)(src + i));
        __m128i hi = _mm_and_si128(_mm_srli_epi32(v, 4), mask0f);
        __m128i lo = _mm_and_si128(v, mask0f);
        __m128i valid = _mm_and_si128(
            _mm_shuffle_epi8(hi_lut, hi),
            _mm_shuffle_epi8(lo_lut, lo));
        if (_mm_movemask_epi8(_mm_cmpeq_epi8(valid, zero)) != 0) {
            return -1;
        }
        __m128i roll = _mm_shuffle_epi8(roll_lut, hi);
        __m128i plus = _mm_and_si128(_mm_cmpeq_epi8(v, v_plus), v_three);
        __m128i s = _mm_add_epi8(_mm_add_epi8(v, roll), plus);
        __m128i p16 = _mm_maddubs_epi16(s, madd1);
        __m128i acc = _mm_madd_epi16(p16, madd2);
        __m128i shuf = _mm_shuffle_epi8(acc, pack_shuf);
        _mm_storel_epi64((__m128i *)(dst + out), shuf);
        _mm_storel_epi64((__m128i *)(dst + out + 4), _mm_srli_si128(shuf, 4));
        i += 16;
        out += 12;
    }
    *out_written = out;
    return (int64_t)i;
}

FUTUREOX_SCAN_TARGET_AVX2
static inline __m256i base64_encode_pack_avx2(__m256i in) {
    const __m256i shuf = _mm256_setr_epi8(
        1, 0, 2, 1, 4, 3, 5, 4, 7, 6, 8, 7, 10, 9, 11, 10,
        1, 0, 2, 1, 4, 3, 5, 4, 7, 6, 8, 7, 10, 9, 11, 10);
    const __m256i mask0 = _mm256_set1_epi32(0x0FC0FC00);
    const __m256i mul0 = _mm256_set1_epi32(0x04000040);
    const __m256i mask1 = _mm256_set1_epi32(0x003F03F0);
    const __m256i mul1 = _mm256_set1_epi32(0x01000010);
    __m256i str = _mm256_shuffle_epi8(in, shuf);
    __m256i t0 = _mm256_and_si256(str, mask0);
    __m256i t1 = _mm256_mulhi_epu16(t0, mul0);
    __m256i t2 = _mm256_and_si256(str, mask1);
    __m256i t3 = _mm256_mullo_epi16(t2, mul1);
    return _mm256_or_si256(t1, t3);
}

FUTUREOX_SCAN_TARGET_AVX2
static inline __m256i base64_encode_ascii_avx2(__m256i s) {
    const __m256i lut_offset = _mm256_setr_epi8(
        71, -4, -4, -4, -4, -4, -4, -4, -4, -4, -4, -19, -16, 65, 0, 0,
        71, -4, -4, -4, -4, -4, -4, -4, -4, -4, -4, -19, -16, 65, 0, 0);
    const __m256i c_51 = _mm256_set1_epi8(51);
    const __m256i c_25 = _mm256_set1_epi8(25);
    const __m256i c_13 = _mm256_set1_epi8(13);
    const __m256i zero = _mm256_setzero_si256();
    __m256i idx = _mm256_subs_epu8(s, c_51);
    __m256i lt_26 = _mm256_cmpeq_epi8(_mm256_subs_epu8(s, c_25), zero);
    idx = _mm256_add_epi8(idx, _mm256_and_si256(lt_26, c_13));
    return _mm256_add_epi8(s, _mm256_shuffle_epi8(lut_offset, idx));
}

FUTUREOX_SCAN_TARGET_AVX2
static size_t base64_encode_blocks_avx2(
    const uint8_t *src,
    size_t src_len,
    uint8_t *dst,
    size_t *out_written
) {
    size_t i = 0;
    size_t out = 0;
    while (src_len - i >= 28) {
        __m128i lo = _mm_loadu_si128((const __m128i *)(src + i));
        __m128i hi = _mm_loadu_si128((const __m128i *)(src + i + 12));
        __m256i in = _mm256_inserti128_si256(_mm256_castsi128_si256(lo), hi, 1);
        __m256i ascii = base64_encode_ascii_avx2(base64_encode_pack_avx2(in));
        _mm256_storeu_si256((__m256i *)(dst + out), ascii);
        i += 24;
        out += 32;
    }
    if (src_len - i >= 24) {
        __m128i lo = _mm_loadu_si128((const __m128i *)(src + i));
        __m128i hi8 = _mm_loadl_epi64((const __m128i *)(src + i + 12));
        uint32_t tail4 = (uint32_t)src[i + 20] |
                         ((uint32_t)src[i + 21] << 8) |
                         ((uint32_t)src[i + 22] << 16) |
                         ((uint32_t)src[i + 23] << 24);
        __m128i hi4 = _mm_cvtsi32_si128((int)tail4);
        __m128i hi = _mm_unpacklo_epi64(hi8, hi4);
        __m256i in = _mm256_inserti128_si256(_mm256_castsi128_si256(lo), hi, 1);
        __m256i ascii = base64_encode_ascii_avx2(base64_encode_pack_avx2(in));
        _mm256_storeu_si256((__m256i *)(dst + out), ascii);
        i += 24;
        out += 32;
    }
    *out_written = out;
    return i;
}

FUTUREOX_SCAN_TARGET_SSSE3
static inline __m128i base64_encode_pack_ssse3(__m128i in) {
    const __m128i shuf = _mm_setr_epi8(1, 0, 2, 1, 4, 3, 5, 4, 7, 6, 8, 7, 10, 9, 11, 10);
    const __m128i mask0 = _mm_set1_epi32(0x0FC0FC00);
    const __m128i mul0 = _mm_set1_epi32(0x04000040);
    const __m128i mask1 = _mm_set1_epi32(0x003F03F0);
    const __m128i mul1 = _mm_set1_epi32(0x01000010);
    __m128i str = _mm_shuffle_epi8(in, shuf);
    __m128i t0 = _mm_and_si128(str, mask0);
    __m128i t1 = _mm_mulhi_epu16(t0, mul0);
    __m128i t2 = _mm_and_si128(str, mask1);
    __m128i t3 = _mm_mullo_epi16(t2, mul1);
    return _mm_or_si128(t1, t3);
}

FUTUREOX_SCAN_TARGET_SSSE3
static inline __m128i base64_encode_ascii_ssse3(__m128i s) {
    const __m128i lut_offset = _mm_setr_epi8(
        71, -4, -4, -4, -4, -4, -4, -4, -4, -4, -4, -19, -16, 65, 0, 0);
    const __m128i c_51 = _mm_set1_epi8(51);
    const __m128i c_25 = _mm_set1_epi8(25);
    const __m128i c_13 = _mm_set1_epi8(13);
    const __m128i zero = _mm_setzero_si128();
    __m128i idx = _mm_subs_epu8(s, c_51);
    __m128i lt_26 = _mm_cmpeq_epi8(_mm_subs_epu8(s, c_25), zero);
    idx = _mm_add_epi8(idx, _mm_and_si128(lt_26, c_13));
    return _mm_add_epi8(s, _mm_shuffle_epi8(lut_offset, idx));
}

FUTUREOX_SCAN_TARGET_SSSE3
static size_t base64_encode_blocks_ssse3(
    const uint8_t *src,
    size_t src_len,
    uint8_t *dst,
    size_t *out_written
) {
    size_t i = 0;
    size_t out = 0;
    while (i + 16 <= src_len) {
        __m128i in = _mm_loadu_si128((const __m128i *)(src + i));
        __m128i ascii = base64_encode_ascii_ssse3(base64_encode_pack_ssse3(in));
        _mm_storeu_si128((__m128i *)(dst + out), ascii);
        i += 12;
        out += 16;
    }
    if (src_len - i >= 12) {
        __m128i lo8 = _mm_loadl_epi64((const __m128i *)(src + i));
        uint32_t tail4 = (uint32_t)src[i + 8] |
                         ((uint32_t)src[i + 9] << 8) |
                         ((uint32_t)src[i + 10] << 16) |
                         ((uint32_t)src[i + 11] << 24);
        __m128i in = _mm_unpacklo_epi64(lo8, _mm_cvtsi32_si128((int)tail4));
        __m128i ascii = base64_encode_ascii_ssse3(base64_encode_pack_ssse3(in));
        _mm_storeu_si128((__m128i *)(dst + out), ascii);
        i += 12;
        out += 16;
    }
    *out_written = out;
    return i;
}

FUTUREOX_SCAN_TARGET_AVX2
static int32_t rgba8_is_fully_opaque_avx2(const uint8_t *rgba, size_t byte_len) {
    size_t i = 0;
    const __m256i alpha_mask = _mm256_set1_epi32((int)0xFF000000u);
    while (i + 128 <= byte_len) {
        __m256i v0 = _mm256_loadu_si256((const __m256i *)(rgba + i));
        __m256i v1 = _mm256_loadu_si256((const __m256i *)(rgba + i + 32));
        __m256i v2 = _mm256_loadu_si256((const __m256i *)(rgba + i + 64));
        __m256i v3 = _mm256_loadu_si256((const __m256i *)(rgba + i + 96));
        __m256i combined = _mm256_and_si256(
            _mm256_and_si256(v0, v1),
            _mm256_and_si256(v2, v3));
        if (!_mm256_testc_si256(combined, alpha_mask)) {
            return 0;
        }
        i += 128;
    }
    while (i + 32 <= byte_len) {
        __m256i v = _mm256_loadu_si256((const __m256i *)(rgba + i));
        if (!_mm256_testc_si256(v, alpha_mask)) {
            return 0;
        }
        i += 32;
    }
    for (; i < byte_len; i += 4) {
        if (rgba[i + 3] != 0xFFu) {
            return 0;
        }
    }
    return 1;
}

FUTUREOX_SCAN_TARGET_AVX512
static int32_t rgba8_is_fully_opaque_avx512(const uint8_t *rgba, size_t byte_len) {
    size_t i = 0;
    const __m512i alpha_mask = _mm512_set1_epi32((int)0xFF000000u);
    while (i + 256 <= byte_len) {
        const __m512i v0 = _mm512_loadu_si512((const void *)(rgba + i));
        const __m512i v1 = _mm512_loadu_si512((const void *)(rgba + i + 64));
        const __m512i v2 = _mm512_loadu_si512((const void *)(rgba + i + 128));
        const __m512i v3 = _mm512_loadu_si512((const void *)(rgba + i + 192));
        const __m512i combined = _mm512_and_si512(
            _mm512_and_si512(v0, v1), _mm512_and_si512(v2, v3));
        const __mmask16 eq = _mm512_cmpeq_epi32_mask(
            _mm512_and_si512(combined, alpha_mask), alpha_mask);
        if (eq != 0xFFFFu) {
            return 0;
        }
        i += 256;
    }
    while (i + 64 <= byte_len) {
        const __m512i v = _mm512_loadu_si512((const void *)(rgba + i));
        const __mmask16 eq = _mm512_cmpeq_epi32_mask(
            _mm512_and_si512(v, alpha_mask), alpha_mask);
        if (eq != 0xFFFFu) {
            return 0;
        }
        i += 64;
    }
    for (; i < byte_len; i += 4) {
        if (rgba[i + 3] != 0xFFu) {
            return 0;
        }
    }
    return 1;
}
#endif

#if defined(FUTUREOX_HAVE_NEON)
static inline uint8x16x4_t neon_b64_load_table(const uint8_t *table) {
    uint8x16x4_t t;
    t.val[0] = vld1q_u8(table);
    t.val[1] = vld1q_u8(table + 16);
    t.val[2] = vld1q_u8(table + 32);
    t.val[3] = vld1q_u8(table + 48);
    return t;
}

static inline uint8x16_t neon_b64_sextets(
    uint8x16_t v,
    uint8x16x4_t tbl_lo,
    uint8x16x4_t tbl_hi,
    uint8x16_t *bad
) {
    uint8x16_t s = vorrq_u8(
        vqtbl4q_u8(tbl_lo, v),
        vqtbl4q_u8(tbl_hi, vsubq_u8(v, vdupq_n_u8(64))));
    *bad = vorrq_u8(*bad, vorrq_u8(s, v));
    return s;
}
#endif

size_t futureox_simd_json_plain_ascii_prefix(const uint8_t *buf, size_t len) {
    size_t i = 0;
#if defined(FUTUREOX_HAVE_NEON)
    const int8x16_t v_min = vdupq_n_s8(0x20);
    const uint8x16_t v_quote = vdupq_n_u8((uint8_t)'"');
    const uint8x16_t v_slash = vdupq_n_u8((uint8_t)'\\');
    while (i + 64 <= len) {
        uint8x16_t c0 = vld1q_u8(buf + i);
        uint8x16_t c1 = vld1q_u8(buf + i + 16);
        uint8x16_t c2 = vld1q_u8(buf + i + 32);
        uint8x16_t c3 = vld1q_u8(buf + i + 48);
        uint8x16_t b0 = vorrq_u8(
            vcltq_s8(vreinterpretq_s8_u8(c0), v_min),
            vorrq_u8(vceqq_u8(c0, v_quote), vceqq_u8(c0, v_slash)));
        uint8x16_t b1 = vorrq_u8(
            vcltq_s8(vreinterpretq_s8_u8(c1), v_min),
            vorrq_u8(vceqq_u8(c1, v_quote), vceqq_u8(c1, v_slash)));
        uint8x16_t b2 = vorrq_u8(
            vcltq_s8(vreinterpretq_s8_u8(c2), v_min),
            vorrq_u8(vceqq_u8(c2, v_quote), vceqq_u8(c2, v_slash)));
        uint8x16_t b3 = vorrq_u8(
            vcltq_s8(vreinterpretq_s8_u8(c3), v_min),
            vorrq_u8(vceqq_u8(c3, v_quote), vceqq_u8(c3, v_slash)));
        uint8x16_t any_bad = vorrq_u8(vorrq_u8(b0, b1), vorrq_u8(b2, b3));
        if (vmaxvq_u8(any_bad) != 0) {
            break;
        }
        i += 64;
    }
    while (i + 16 <= len) {
        uint8x16_t chunk = vld1q_u8(buf + i);
        uint8x16_t bad = vorrq_u8(
            vcltq_s8(vreinterpretq_s8_u8(chunk), v_min),
            vorrq_u8(vceqq_u8(chunk, v_quote), vceqq_u8(chunk, v_slash)));
        if (vmaxvq_u8(bad) != 0) {
            return i + futureox_neon_first_nonzero_byte(bad);
        }
        i += 16;
    }
#elif defined(FUTUREOX_HAVE_SSE2)
#if defined(FUTUREOX_HAVE_AVX2_DISPATCH)
    if (len >= 32 && cpu_has_avx2()) {
        return json_plain_ascii_prefix_avx2(buf, len);
    }
#endif
    const __m128i v_quote = _mm_set1_epi8('"');
    const __m128i v_slash = _mm_set1_epi8('\\');
    const __m128i v_min = _mm_set1_epi8(0x20);
    while (i + 64 <= len) {
        __m128i c0 = _mm_loadu_si128((const __m128i *)(buf + i));
        __m128i c1 = _mm_loadu_si128((const __m128i *)(buf + i + 16));
        __m128i c2 = _mm_loadu_si128((const __m128i *)(buf + i + 32));
        __m128i c3 = _mm_loadu_si128((const __m128i *)(buf + i + 48));
        __m128i b0 = _mm_or_si128(
            _mm_cmpgt_epi8(v_min, c0),
            _mm_or_si128(_mm_cmpeq_epi8(c0, v_quote), _mm_cmpeq_epi8(c0, v_slash)));
        __m128i b1 = _mm_or_si128(
            _mm_cmpgt_epi8(v_min, c1),
            _mm_or_si128(_mm_cmpeq_epi8(c1, v_quote), _mm_cmpeq_epi8(c1, v_slash)));
        __m128i b2 = _mm_or_si128(
            _mm_cmpgt_epi8(v_min, c2),
            _mm_or_si128(_mm_cmpeq_epi8(c2, v_quote), _mm_cmpeq_epi8(c2, v_slash)));
        __m128i b3 = _mm_or_si128(
            _mm_cmpgt_epi8(v_min, c3),
            _mm_or_si128(_mm_cmpeq_epi8(c3, v_quote), _mm_cmpeq_epi8(c3, v_slash)));
        __m128i any_bad = _mm_or_si128(_mm_or_si128(b0, b1), _mm_or_si128(b2, b3));
        if (_mm_movemask_epi8(any_bad) != 0) {
            break;
        }
        i += 64;
    }
    while (i + 16 <= len) {
        __m128i chunk = _mm_loadu_si128((const __m128i *)(buf + i));
        __m128i bad = _mm_or_si128(
            _mm_cmpgt_epi8(v_min, chunk),
            _mm_or_si128(_mm_cmpeq_epi8(chunk, v_quote), _mm_cmpeq_epi8(chunk, v_slash)));
        const uint32_t bad_mask = (uint32_t)_mm_movemask_epi8(bad) & 0xFFFFu;
        if (bad_mask != 0u) {
            return i + futureox_scan_ctz32(bad_mask);
        }
        i += 16;
    }
#endif
    while (i < len && is_plain_json_ascii(buf[i])) {
        i++;
    }
    return i;
}

size_t futureox_simd_json_whitespace_prefix(const uint8_t *buf, size_t len) {
    size_t i = 0;
#if defined(FUTUREOX_HAVE_NEON)
    const uint8x16_t v_space = vdupq_n_u8((uint8_t)' ');
    const uint8x16_t v_tab = vdupq_n_u8((uint8_t)'\t');
    const uint8x16_t v_lf = vdupq_n_u8((uint8_t)'\n');
    const uint8x16_t v_cr = vdupq_n_u8((uint8_t)'\r');
    while (i + 64 <= len) {
        uint8x16_t c0 = vld1q_u8(buf + i);
        uint8x16_t c1 = vld1q_u8(buf + i + 16);
        uint8x16_t c2 = vld1q_u8(buf + i + 32);
        uint8x16_t c3 = vld1q_u8(buf + i + 48);
        uint8x16_t ok0 = vorrq_u8(
            vorrq_u8(vceqq_u8(c0, v_space), vceqq_u8(c0, v_tab)),
            vorrq_u8(vceqq_u8(c0, v_lf), vceqq_u8(c0, v_cr)));
        uint8x16_t ok1 = vorrq_u8(
            vorrq_u8(vceqq_u8(c1, v_space), vceqq_u8(c1, v_tab)),
            vorrq_u8(vceqq_u8(c1, v_lf), vceqq_u8(c1, v_cr)));
        uint8x16_t ok2 = vorrq_u8(
            vorrq_u8(vceqq_u8(c2, v_space), vceqq_u8(c2, v_tab)),
            vorrq_u8(vceqq_u8(c2, v_lf), vceqq_u8(c2, v_cr)));
        uint8x16_t ok3 = vorrq_u8(
            vorrq_u8(vceqq_u8(c3, v_space), vceqq_u8(c3, v_tab)),
            vorrq_u8(vceqq_u8(c3, v_lf), vceqq_u8(c3, v_cr)));
        uint8x16_t all_ok = vandq_u8(vandq_u8(ok0, ok1), vandq_u8(ok2, ok3));
        if (vminvq_u8(all_ok) == 0) {
            break;
        }
        i += 64;
    }
    while (i + 16 <= len) {
        uint8x16_t chunk = vld1q_u8(buf + i);
        uint8x16_t ok = vorrq_u8(
            vorrq_u8(vceqq_u8(chunk, v_space), vceqq_u8(chunk, v_tab)),
            vorrq_u8(vceqq_u8(chunk, v_lf), vceqq_u8(chunk, v_cr)));
        if (vminvq_u8(ok) == 0) {
            return i + futureox_neon_first_nonzero_byte(vmvnq_u8(ok));
        }
        i += 16;
    }
#elif defined(FUTUREOX_HAVE_SSE2)
#if defined(FUTUREOX_HAVE_AVX2_DISPATCH)
    if (len >= 32 && cpu_has_avx2()) {
        return json_whitespace_prefix_avx2(buf, len);
    }
#endif
    const __m128i v_space = _mm_set1_epi8(' ');
    const __m128i v_tab = _mm_set1_epi8('\t');
    const __m128i v_lf = _mm_set1_epi8('\n');
    const __m128i v_cr = _mm_set1_epi8('\r');
    while (i + 16 <= len) {
        __m128i chunk = _mm_loadu_si128((const __m128i *)(buf + i));
        __m128i ok = _mm_or_si128(
            _mm_or_si128(_mm_cmpeq_epi8(chunk, v_space), _mm_cmpeq_epi8(chunk, v_tab)),
            _mm_or_si128(_mm_cmpeq_epi8(chunk, v_lf), _mm_cmpeq_epi8(chunk, v_cr)));
        const uint32_t ws_mask = (uint32_t)_mm_movemask_epi8(ok) & 0xFFFFu;
        if (ws_mask != 0xFFFFu) {
            return i + futureox_scan_ctz32((~ws_mask) & 0xFFFFu);
        }
        i += 16;
    }
#endif
    while (i < len && is_json_whitespace(buf[i])) {
        i++;
    }
    return i;
}

int64_t futureox_simd_base64_decoded_len(const uint8_t *buf, size_t len) {
    if (len < 4 || (len & 3u) != 0) {
        return -1;
    }
    size_t pad = 0;
    if (buf[len - 1] == '=') {
        pad = (buf[len - 2] == '=') ? 2u : 1u;
    }
    size_t body = len - pad;
    size_t i = 0;
#if defined(FUTUREOX_HAVE_NEON)
    const uint8x16_t hi_lut = vld1q_u8(FUTUREOX_B64_HI_NIBBLE);
    const uint8x16_t lo_lut = vld1q_u8(FUTUREOX_B64_LO_NIBBLE);
    const uint8x16_t mask0f = vdupq_n_u8(0x0F);
    while (i + 64 <= body) {
        uint8x16_t v0 = vld1q_u8(buf + i);
        uint8x16_t v1 = vld1q_u8(buf + i + 16);
        uint8x16_t v2 = vld1q_u8(buf + i + 32);
        uint8x16_t v3 = vld1q_u8(buf + i + 48);
        uint8x16_t ok0 = vtstq_u8(
            vqtbl1q_u8(hi_lut, vshrq_n_u8(v0, 4)),
            vqtbl1q_u8(lo_lut, vandq_u8(v0, mask0f)));
        uint8x16_t ok1 = vtstq_u8(
            vqtbl1q_u8(hi_lut, vshrq_n_u8(v1, 4)),
            vqtbl1q_u8(lo_lut, vandq_u8(v1, mask0f)));
        uint8x16_t ok2 = vtstq_u8(
            vqtbl1q_u8(hi_lut, vshrq_n_u8(v2, 4)),
            vqtbl1q_u8(lo_lut, vandq_u8(v2, mask0f)));
        uint8x16_t ok3 = vtstq_u8(
            vqtbl1q_u8(hi_lut, vshrq_n_u8(v3, 4)),
            vqtbl1q_u8(lo_lut, vandq_u8(v3, mask0f)));
        uint8x16_t all_ok = vandq_u8(vandq_u8(ok0, ok1), vandq_u8(ok2, ok3));
        if (vminvq_u8(all_ok) == 0) {
            return -1;
        }
        i += 64;
    }
    while (i + 16 <= body) {
        uint8x16_t v = vld1q_u8(buf + i);
        uint8x16_t ok = vtstq_u8(
            vqtbl1q_u8(hi_lut, vshrq_n_u8(v, 4)),
            vqtbl1q_u8(lo_lut, vandq_u8(v, mask0f)));
        if (vminvq_u8(ok) == 0) {
            return -1;
        }
        i += 16;
    }
#elif defined(FUTUREOX_HAVE_SSE2)
#if defined(FUTUREOX_HAVE_AVX2_DISPATCH)
    if (body >= 32 && cpu_has_avx2()) {
        int64_t advanced = base64_body_valid_avx2(buf, body);
        if (advanced < 0) {
            return -1;
        }
        i = (size_t)advanced;
    }
    if (i + 16 <= body && cpu_has_ssse3()) {
        int64_t advanced = base64_body_valid_ssse3(buf + i, body - i);
        if (advanced < 0) {
            return -1;
        }
        i += (size_t)advanced;
    }
#endif
    const __m128i zero = _mm_setzero_si128();
    const __m128i c_A = _mm_set1_epi8('A');
    const __m128i c_a = _mm_set1_epi8('a');
    const __m128i c_0 = _mm_set1_epi8('0');
    const __m128i c_25 = _mm_set1_epi8(25);
    const __m128i c_9 = _mm_set1_epi8(9);
    const __m128i c_plus = _mm_set1_epi8('+');
    const __m128i c_slash = _mm_set1_epi8('/');
    while (i + 16 <= body) {
        __m128i v = _mm_loadu_si128((const __m128i *)(buf + i));
        __m128i ok_upper = _mm_cmpeq_epi8(
            _mm_subs_epu8(_mm_sub_epi8(v, c_A), c_25), zero);
        __m128i ok_lower = _mm_cmpeq_epi8(
            _mm_subs_epu8(_mm_sub_epi8(v, c_a), c_25), zero);
        __m128i ok_digit = _mm_cmpeq_epi8(
            _mm_subs_epu8(_mm_sub_epi8(v, c_0), c_9), zero);
        __m128i ok_sym = _mm_or_si128(
            _mm_cmpeq_epi8(v, c_plus), _mm_cmpeq_epi8(v, c_slash));
        __m128i ok = _mm_or_si128(_mm_or_si128(ok_upper, ok_lower), _mm_or_si128(ok_digit, ok_sym));
        if (_mm_movemask_epi8(ok) != 0xFFFF) {
            return -1;
        }
        i += 16;
    }
#endif
    while (i < body) {
        if (base64_sextet(buf[i]) < 0) {
            return -1;
        }
        i++;
    }
    if (pad == 1) {
        int s = base64_sextet(buf[len - 2]);
        if (s < 0 || (s & 0x3) != 0) return -1;
    } else if (pad == 2) {
        int s = base64_sextet(buf[len - 3]);
        if (s < 0 || (s & 0xF) != 0) return -1;
    }
    return (int64_t)((len / 4u) * 3u - pad);
}

/*
 * Single-pass canonical padded Base64 decoder.
 * Rejects non-canonical trailing pad bits, invalid alphabet bytes, or
 * `dst_cap < decoded_len` by returning -1.
 */
int64_t futureox_simd_base64_decode(
    const uint8_t *src,
    size_t src_len,
    uint8_t *dst,
    size_t dst_cap
) {
    if (src_len < 4 || (src_len & 3u) != 0) {
        return -1;
    }
    size_t pad = 0;
    if (src[src_len - 1] == '=') {
        pad = (src[src_len - 2] == '=') ? 2u : 1u;
    }
    size_t expected_len = (src_len / 4u) * 3u - pad;
    if (dst_cap < expected_len) {
        return -1;
    }
    size_t full_quads_end = pad ? (src_len - 4u) : src_len;
    size_t i = 0;
    size_t out = 0;

#if defined(FUTUREOX_HAVE_NEON)
    const uint8x16x4_t tbl_lo = neon_b64_load_table(FUTUREOX_B64_DECODE_LO);
    const uint8x16x4_t tbl_hi = neon_b64_load_table(FUTUREOX_B64_DECODE_HI);
    uint8x16_t bad = vdupq_n_u8(0);
    while (i + 64 <= full_quads_end) {
        uint8x16x4_t in = vld4q_u8(src + i);
        bad = vdupq_n_u8(0);
        uint8x16_t s0 = neon_b64_sextets(in.val[0], tbl_lo, tbl_hi, &bad);
        uint8x16_t s1 = neon_b64_sextets(in.val[1], tbl_lo, tbl_hi, &bad);
        uint8x16_t s2 = neon_b64_sextets(in.val[2], tbl_lo, tbl_hi, &bad);
        uint8x16_t s3 = neon_b64_sextets(in.val[3], tbl_lo, tbl_hi, &bad);
        if (vmaxvq_u8(bad) >= 0x80u) {
            return -1;
        }
        uint8x16x3_t rgb;
        rgb.val[0] = vorrq_u8(vshlq_n_u8(s0, 2), vshrq_n_u8(s1, 4));
        rgb.val[1] = vorrq_u8(vshlq_n_u8(s1, 4), vshrq_n_u8(s2, 2));
        rgb.val[2] = vorrq_u8(vshlq_n_u8(s2, 6), s3);
        vst3q_u8(dst + out, rgb);
        i += 64;
        out += 48;
    }

#elif defined(FUTUREOX_HAVE_SSE2)
#if defined(FUTUREOX_HAVE_AVX2_DISPATCH)
    if (full_quads_end >= 32 && cpu_has_avx2()) {
        int64_t advanced = base64_decode_quads_avx2(src, full_quads_end, dst, &out);
        if (advanced < 0) {
            return -1;
        }
        i = (size_t)advanced;
    }
    if (i + 16 <= full_quads_end && cpu_has_ssse3()) {
        size_t written = 0;
        int64_t advanced = base64_decode_quads_ssse3(
            src + i, full_quads_end - i, dst + out, &written);
        if (advanced < 0) {
            return -1;
        }
        i += (size_t)advanced;
        out += written;
    }
#endif
    {
        const __m128i zero = _mm_setzero_si128();
        const __m128i c_A = _mm_set1_epi8('A'), c_Z = _mm_set1_epi8('Z');
        const __m128i c_a = _mm_set1_epi8('a'), c_z = _mm_set1_epi8('z');
        const __m128i c_0 = _mm_set1_epi8('0'), c_9 = _mm_set1_epi8('9');
        const __m128i c_plus = _mm_set1_epi8('+'), c_slash = _mm_set1_epi8('/');
        const __m128i off_up = _mm_set1_epi8((char)(256 - 65));
        const __m128i off_lo = _mm_set1_epi8((char)(256 - 71));
        const __m128i off_di = _mm_set1_epi8(4);
        const __m128i off_pl = _mm_set1_epi8(19);
        const __m128i off_sl = _mm_set1_epi8(16);
        _Alignas(16) uint8_t s[16];
        while (i + 16 <= full_quads_end) {
            __m128i v = _mm_loadu_si128((const __m128i *)(src + i));
            __m128i m_up = _mm_and_si128(
                _mm_cmpeq_epi8(_mm_subs_epu8(v, c_Z), zero),
                _mm_cmpeq_epi8(_mm_subs_epu8(c_A, v), zero));
            __m128i m_lo = _mm_and_si128(
                _mm_cmpeq_epi8(_mm_subs_epu8(v, c_z), zero),
                _mm_cmpeq_epi8(_mm_subs_epu8(c_a, v), zero));
            __m128i m_di = _mm_and_si128(
                _mm_cmpeq_epi8(_mm_subs_epu8(v, c_9), zero),
                _mm_cmpeq_epi8(_mm_subs_epu8(c_0, v), zero));
            __m128i m_pl = _mm_cmpeq_epi8(v, c_plus);
            __m128i m_sl = _mm_cmpeq_epi8(v, c_slash);
            __m128i ok = _mm_or_si128(
                _mm_or_si128(m_up, m_lo),
                _mm_or_si128(m_di, _mm_or_si128(m_pl, m_sl)));
            if (_mm_movemask_epi8(ok) != 0xFFFF) {
                return -1;
            }
            __m128i delta = _mm_or_si128(
                _mm_or_si128(_mm_and_si128(m_up, off_up), _mm_and_si128(m_lo, off_lo)),
                _mm_or_si128(_mm_and_si128(m_di, off_di),
                             _mm_or_si128(_mm_and_si128(m_pl, off_pl),
                                          _mm_and_si128(m_sl, off_sl))));
            _mm_storeu_si128((__m128i *)s, _mm_add_epi8(v, delta));
            for (size_t q = 0; q < 16; q += 4) {
                uint32_t acc = ((uint32_t)s[q] << 18) |
                               ((uint32_t)s[q + 1] << 12) |
                               ((uint32_t)s[q + 2] << 6) |
                               (uint32_t)s[q + 3];
                dst[out] = (uint8_t)(acc >> 16);
                dst[out + 1] = (uint8_t)(acc >> 8);
                dst[out + 2] = (uint8_t)acc;
                out += 3;
            }
            i += 16;
        }
    }
#endif

    while (i < full_quads_end) {
        int s0 = base64_sextet(src[i]);
        int s1 = base64_sextet(src[i + 1]);
        int s2 = base64_sextet(src[i + 2]);
        int s3 = base64_sextet(src[i + 3]);
        if ((s0 | s1 | s2 | s3) < 0) {
            return -1;
        }
        uint32_t acc = ((uint32_t)s0 << 18) | ((uint32_t)s1 << 12) | ((uint32_t)s2 << 6) | (uint32_t)s3;
        dst[out] = (uint8_t)(acc >> 16);
        dst[out + 1] = (uint8_t)(acc >> 8);
        dst[out + 2] = (uint8_t)acc;
        i += 4;
        out += 3;
    }

    if (pad == 1) {
        int s0 = base64_sextet(src[i]);
        int s1 = base64_sextet(src[i + 1]);
        int s2 = base64_sextet(src[i + 2]);
        if ((s0 | s1 | s2) < 0 || (s2 & 0x3) != 0) {
            return -1;
        }
        uint32_t acc = ((uint32_t)s0 << 18) | ((uint32_t)s1 << 12) | ((uint32_t)s2 << 6);
        dst[out] = (uint8_t)(acc >> 16);
        dst[out + 1] = (uint8_t)(acc >> 8);
        out += 2;
    } else if (pad == 2) {
        int s0 = base64_sextet(src[i]);
        int s1 = base64_sextet(src[i + 1]);
        if ((s0 | s1) < 0 || (s1 & 0xF) != 0) {
            return -1;
        }
        uint32_t acc = ((uint32_t)s0 << 18) | ((uint32_t)s1 << 12);
        dst[out] = (uint8_t)(acc >> 16);
        out += 1;
    }
    return (int64_t)out;
}

/*
 * Standard padded Base64 encoder (`dst` must hold at least `((src_len + 2) / 3) * 4` bytes).
 * Returns exact number of encoded ASCII bytes written.
 */
size_t futureox_simd_base64_encode(const uint8_t *src, size_t src_len, uint8_t *dst) {
    size_t i = 0;
    size_t out = 0;
#if defined(FUTUREOX_HAVE_NEON)
    if (src_len >= 48) {
        uint8x16x4_t lut;
        lut.val[0] = vld1q_u8(FUTUREOX_B64_ENCODE_TABLE);
        lut.val[1] = vld1q_u8(FUTUREOX_B64_ENCODE_TABLE + 16);
        lut.val[2] = vld1q_u8(FUTUREOX_B64_ENCODE_TABLE + 32);
        lut.val[3] = vld1q_u8(FUTUREOX_B64_ENCODE_TABLE + 48);
        const uint8x16_t mask_3f = vdupq_n_u8(0x3Fu);
        while (i + 48 <= src_len) {
            uint8x16x3_t in = vld3q_u8(src + i);
            uint8x16_t s0 = vshrq_n_u8(in.val[0], 2);
            uint8x16_t s1 = vandq_u8(vorrq_u8(vshlq_n_u8(in.val[0], 4), vshrq_n_u8(in.val[1], 4)), mask_3f);
            uint8x16_t s2 = vandq_u8(vorrq_u8(vshlq_n_u8(in.val[1], 2), vshrq_n_u8(in.val[2], 6)), mask_3f);
            uint8x16_t s3 = vandq_u8(in.val[2], mask_3f);
            uint8x16x4_t enc;
            enc.val[0] = vqtbl4q_u8(lut, s0);
            enc.val[1] = vqtbl4q_u8(lut, s1);
            enc.val[2] = vqtbl4q_u8(lut, s2);
            enc.val[3] = vqtbl4q_u8(lut, s3);
            vst4q_u8(dst + out, enc);
            i += 48;
            out += 64;
        }
    }
#elif defined(FUTUREOX_HAVE_AVX2_DISPATCH)
    if (src_len >= 24 && cpu_has_avx2()) {
        i = base64_encode_blocks_avx2(src, src_len, dst, &out);
        if (src_len - i >= 12) {
            size_t written = 0;
            i += base64_encode_blocks_ssse3(src + i, src_len - i, dst + out, &written);
            out += written;
        }
    } else if (src_len >= 12 && cpu_has_ssse3()) {
        i = base64_encode_blocks_ssse3(src, src_len, dst, &out);
    }
#endif
    while (i + 3 <= src_len) {
        uint32_t acc = ((uint32_t)src[i] << 16) | ((uint32_t)src[i + 1] << 8) | (uint32_t)src[i + 2];
        dst[out] = FUTUREOX_B64_ENCODE_TABLE[(acc >> 18) & 0x3Fu];
        dst[out + 1] = FUTUREOX_B64_ENCODE_TABLE[(acc >> 12) & 0x3Fu];
        dst[out + 2] = FUTUREOX_B64_ENCODE_TABLE[(acc >> 6) & 0x3Fu];
        dst[out + 3] = FUTUREOX_B64_ENCODE_TABLE[acc & 0x3Fu];
        i += 3;
        out += 4;
    }
    size_t rem = src_len - i;
    if (rem == 1) {
        uint32_t b0 = src[i];
        dst[out] = FUTUREOX_B64_ENCODE_TABLE[b0 >> 2];
        dst[out + 1] = FUTUREOX_B64_ENCODE_TABLE[(b0 & 0x03u) << 4];
        dst[out + 2] = '=';
        dst[out + 3] = '=';
        out += 4;
    } else if (rem == 2) {
        uint32_t b0 = src[i], b1 = src[i + 1];
        dst[out] = FUTUREOX_B64_ENCODE_TABLE[b0 >> 2];
        dst[out + 1] = FUTUREOX_B64_ENCODE_TABLE[((b0 & 0x03u) << 4) | (b1 >> 4)];
        dst[out + 2] = FUTUREOX_B64_ENCODE_TABLE[(b1 & 0x0Fu) << 2];
        dst[out + 3] = '=';
        out += 4;
    }
    return out;
}

/*
 * Fast RGBA8 all-opaque scan: returns 1 iff `byte_len % 4 == 0` and every
 * pixel's alpha channel (`rgba[4*k + 3]`) is 0xFF.
 */
int32_t futureox_simd_rgba8_is_fully_opaque(const uint8_t *rgba, size_t byte_len) {
#if defined(FUTUREOX_HAVE_AARCH64_ASM)
    return futureox_asm_aarch64_rgba8_is_fully_opaque(rgba, byte_len);
#else
    if ((byte_len & 3u) != 0) {
        return 0;
    }
    size_t i = 0;
#if defined(FUTUREOX_HAVE_NEON)
    while (i + 256 <= byte_len) {
        uint8x16_t acc = vld4q_u8(rgba + i).val[3];
        acc = vandq_u8(acc, vld4q_u8(rgba + i + 64).val[3]);
        acc = vandq_u8(acc, vld4q_u8(rgba + i + 128).val[3]);
        acc = vandq_u8(acc, vld4q_u8(rgba + i + 192).val[3]);
        if (vminvq_u8(acc) != 0xFFu) {
            return 0;
        }
        i += 256;
    }
    while (i + 64 <= byte_len) {
        uint8x16x4_t px = vld4q_u8(rgba + i);
        if (vminvq_u8(px.val[3]) != 0xFFu) {
            return 0;
        }
        i += 64;
    }
#elif defined(FUTUREOX_HAVE_SSE2) && (defined(_WIN32) || defined(__x86_64__) || defined(_M_X64))
#if defined(FUTUREOX_HAVE_AVX2_DISPATCH)
    if (byte_len >= 64 && cpu_has_avx512f()) {
        return rgba8_is_fully_opaque_avx512(rgba, byte_len);
    }
    if (byte_len >= 32 && cpu_has_avx2()) {
        return rgba8_is_fully_opaque_avx2(rgba, byte_len);
    }
#endif
    {
        const __m128i alpha_mask = _mm_set1_epi32((int)0xFF000000u);
        while (i + 64 <= byte_len) {
            __m128i v0 = _mm_loadu_si128((const __m128i *)(rgba + i));
            __m128i v1 = _mm_loadu_si128((const __m128i *)(rgba + i + 16));
            __m128i v2 = _mm_loadu_si128((const __m128i *)(rgba + i + 32));
            __m128i v3 = _mm_loadu_si128((const __m128i *)(rgba + i + 48));
            __m128i combined = _mm_and_si128(
                _mm_and_si128(v0, v1), _mm_and_si128(v2, v3));
            __m128i eq = _mm_cmpeq_epi32(_mm_and_si128(combined, alpha_mask), alpha_mask);
            if (_mm_movemask_epi8(eq) != 0xFFFF) {
                return 0;
            }
            i += 64;
        }
        while (i + 16 <= byte_len) {
            __m128i v = _mm_loadu_si128((const __m128i *)(rgba + i));
            __m128i eq = _mm_cmpeq_epi32(_mm_and_si128(v, alpha_mask), alpha_mask);
            if (_mm_movemask_epi8(eq) != 0xFFFF) {
                return 0;
            }
            i += 16;
        }
    }
#endif
    for (; i < byte_len; i += 4) {
        if (rgba[i + 3] != 0xFFu) {
            return 0;
        }
    }
    return 1;
#endif
}
