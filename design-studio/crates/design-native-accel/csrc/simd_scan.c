#include <stddef.h>
#include <stdint.h>

#if defined(__aarch64__) || defined(_M_ARM64)
#include <arm_neon.h>
#define FUTUREOX_HAVE_NEON 1
#elif defined(__x86_64__) || defined(_M_X64)
#include <emmintrin.h>
#define FUTUREOX_HAVE_SSE2 1
#if (defined(__GNUC__) || defined(__clang__)) && !defined(_MSC_VER)
#include <immintrin.h>
#define FUTUREOX_HAVE_AVX2_DISPATCH 1
#endif
#endif

static inline int is_plain_json_ascii(uint8_t b) {
    return b >= 0x20u && b < 0x80u && b != (uint8_t)'"' && b != (uint8_t)'\\';
}

#if defined(FUTUREOX_HAVE_AVX2_DISPATCH)
__attribute__((target("avx2")))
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
            break;
        }
        i += 32;
    }
    while (i < len && is_plain_json_ascii(buf[i])) {
        i++;
    }
    return i;
}

__attribute__((target("avx2")))
static int64_t base64_body_valid_avx2(const uint8_t *buf, size_t body) {
    size_t i = 0;
    const __m256i zero = _mm256_setzero_si256();
    const __m256i c_A = _mm256_set1_epi8('A'), c_Z = _mm256_set1_epi8('Z');
    const __m256i c_a = _mm256_set1_epi8('a'), c_z = _mm256_set1_epi8('z');
    const __m256i c_0 = _mm256_set1_epi8('0'), c_9 = _mm256_set1_epi8('9');
    const __m256i c_plus = _mm256_set1_epi8('+'), c_slash = _mm256_set1_epi8('/');
    while (i + 32 <= body) {
        __m256i v = _mm256_loadu_si256((const __m256i *)(buf + i));
        __m256i ok_upper = _mm256_and_si256(
            _mm256_cmpeq_epi8(_mm256_subs_epu8(v, c_Z), zero),
            _mm256_cmpeq_epi8(_mm256_subs_epu8(c_A, v), zero));
        __m256i ok_lower = _mm256_and_si256(
            _mm256_cmpeq_epi8(_mm256_subs_epu8(v, c_z), zero),
            _mm256_cmpeq_epi8(_mm256_subs_epu8(c_a, v), zero));
        __m256i ok_digit = _mm256_and_si256(
            _mm256_cmpeq_epi8(_mm256_subs_epu8(v, c_9), zero),
            _mm256_cmpeq_epi8(_mm256_subs_epu8(c_0, v), zero));
        __m256i ok_sym = _mm256_or_si256(
            _mm256_cmpeq_epi8(v, c_plus),
            _mm256_cmpeq_epi8(v, c_slash));
        __m256i ok = _mm256_or_si256(
            _mm256_or_si256(ok_upper, ok_lower),
            _mm256_or_si256(ok_digit, ok_sym));
        if ((uint32_t)_mm256_movemask_epi8(ok) != 0xFFFFFFFFu) {
            return -1;
        }
        i += 32;
    }
    return (int64_t)i;
}
#endif

size_t futureox_simd_json_plain_ascii_prefix(const uint8_t *buf, size_t len) {
    size_t i = 0;
#if defined(FUTUREOX_HAVE_NEON)
    const uint8x16_t v_min = vdupq_n_u8(0x20u);
    const uint8x16_t v_max = vdupq_n_u8(0x80u);
    const uint8x16_t v_quote = vdupq_n_u8((uint8_t)'"');
    const uint8x16_t v_slash = vdupq_n_u8((uint8_t)'\\');
    while (i + 64 <= len) {
        uint8x16_t c0 = vld1q_u8(buf + i);
        uint8x16_t c1 = vld1q_u8(buf + i + 16);
        uint8x16_t c2 = vld1q_u8(buf + i + 32);
        uint8x16_t c3 = vld1q_u8(buf + i + 48);
        uint8x16_t b0 = vorrq_u8(
            vorrq_u8(vcltq_u8(c0, v_min), vcgeq_u8(c0, v_max)),
            vorrq_u8(vceqq_u8(c0, v_quote), vceqq_u8(c0, v_slash)));
        uint8x16_t b1 = vorrq_u8(
            vorrq_u8(vcltq_u8(c1, v_min), vcgeq_u8(c1, v_max)),
            vorrq_u8(vceqq_u8(c1, v_quote), vceqq_u8(c1, v_slash)));
        uint8x16_t b2 = vorrq_u8(
            vorrq_u8(vcltq_u8(c2, v_min), vcgeq_u8(c2, v_max)),
            vorrq_u8(vceqq_u8(c2, v_quote), vceqq_u8(c2, v_slash)));
        uint8x16_t b3 = vorrq_u8(
            vorrq_u8(vcltq_u8(c3, v_min), vcgeq_u8(c3, v_max)),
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
            vorrq_u8(vcltq_u8(chunk, v_min), vcgeq_u8(chunk, v_max)),
            vorrq_u8(vceqq_u8(chunk, v_quote), vceqq_u8(chunk, v_slash))
        );
        if (vmaxvq_u8(bad) != 0) {
            break;
        }
        i += 16;
    }
#elif defined(FUTUREOX_HAVE_SSE2)
#if defined(FUTUREOX_HAVE_AVX2_DISPATCH)
    if (len >= 32 && __builtin_cpu_supports("avx2")) {
        return json_plain_ascii_prefix_avx2(buf, len);
    }
#endif
    const __m128i v_quote = _mm_set1_epi8('"');
    const __m128i v_slash = _mm_set1_epi8('\\');
    const __m128i v_ctrl_bias = _mm_set1_epi8((char)0x80);
    const __m128i v_min_biased = _mm_set1_epi8((char)(0x20 - 0x80));
    while (i + 16 <= len) {
        __m128i chunk = _mm_loadu_si128((const __m128i *)(buf + i));
        int hi_mask = _mm_movemask_epi8(chunk);
        __m128i biased = _mm_xor_si128(chunk, v_ctrl_bias);
        __m128i ctrl = _mm_cmplt_epi8(biased, v_min_biased);
        __m128i special = _mm_or_si128(
            _mm_cmpeq_epi8(chunk, v_quote),
            _mm_cmpeq_epi8(chunk, v_slash)
        );
        int bad_mask = hi_mask | _mm_movemask_epi8(_mm_or_si128(ctrl, special));
        if (bad_mask != 0) {
            break;
        }
        i += 16;
    }
#endif
    while (i < len && is_plain_json_ascii(buf[i])) {
        i++;
    }
    return i;
}

static inline int base64_sextet(uint8_t c) {
    if (c >= 'A' && c <= 'Z') return (int)(c - 'A');
    if (c >= 'a' && c <= 'z') return (int)(c - 'a') + 26;
    if (c >= '0' && c <= '9') return (int)(c - '0') + 52;
    if (c == '+') return 62;
    if (c == '/') return 63;
    return -1;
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
    const uint8x16_t c_A = vdupq_n_u8('A'), c_Z = vdupq_n_u8('Z');
    const uint8x16_t c_a = vdupq_n_u8('a'), c_z = vdupq_n_u8('z');
    const uint8x16_t c_0 = vdupq_n_u8('0'), c_9 = vdupq_n_u8('9');
    const uint8x16_t c_plus = vdupq_n_u8('+'), c_slash = vdupq_n_u8('/');
    while (i + 64 <= body) {
        uint8x16_t v0 = vld1q_u8(buf + i);
        uint8x16_t v1 = vld1q_u8(buf + i + 16);
        uint8x16_t v2 = vld1q_u8(buf + i + 32);
        uint8x16_t v3 = vld1q_u8(buf + i + 48);
        uint8x16_t ok0 = vorrq_u8(
            vorrq_u8(vandq_u8(vcgeq_u8(v0, c_A), vcleq_u8(v0, c_Z)),
                     vandq_u8(vcgeq_u8(v0, c_a), vcleq_u8(v0, c_z))),
            vorrq_u8(vandq_u8(vcgeq_u8(v0, c_0), vcleq_u8(v0, c_9)),
                     vorrq_u8(vceqq_u8(v0, c_plus), vceqq_u8(v0, c_slash))));
        uint8x16_t ok1 = vorrq_u8(
            vorrq_u8(vandq_u8(vcgeq_u8(v1, c_A), vcleq_u8(v1, c_Z)),
                     vandq_u8(vcgeq_u8(v1, c_a), vcleq_u8(v1, c_z))),
            vorrq_u8(vandq_u8(vcgeq_u8(v1, c_0), vcleq_u8(v1, c_9)),
                     vorrq_u8(vceqq_u8(v1, c_plus), vceqq_u8(v1, c_slash))));
        uint8x16_t ok2 = vorrq_u8(
            vorrq_u8(vandq_u8(vcgeq_u8(v2, c_A), vcleq_u8(v2, c_Z)),
                     vandq_u8(vcgeq_u8(v2, c_a), vcleq_u8(v2, c_z))),
            vorrq_u8(vandq_u8(vcgeq_u8(v2, c_0), vcleq_u8(v2, c_9)),
                     vorrq_u8(vceqq_u8(v2, c_plus), vceqq_u8(v2, c_slash))));
        uint8x16_t ok3 = vorrq_u8(
            vorrq_u8(vandq_u8(vcgeq_u8(v3, c_A), vcleq_u8(v3, c_Z)),
                     vandq_u8(vcgeq_u8(v3, c_a), vcleq_u8(v3, c_z))),
            vorrq_u8(vandq_u8(vcgeq_u8(v3, c_0), vcleq_u8(v3, c_9)),
                     vorrq_u8(vceqq_u8(v3, c_plus), vceqq_u8(v3, c_slash))));
        uint8x16_t all_ok = vandq_u8(vandq_u8(ok0, ok1), vandq_u8(ok2, ok3));
        if (vminvq_u8(all_ok) == 0) {
            return -1;
        }
        i += 64;
    }
    while (i + 16 <= body) {
        uint8x16_t v = vld1q_u8(buf + i);
        uint8x16_t ok_upper = vandq_u8(vcgeq_u8(v, c_A), vcleq_u8(v, c_Z));
        uint8x16_t ok_lower = vandq_u8(vcgeq_u8(v, c_a), vcleq_u8(v, c_z));
        uint8x16_t ok_digit = vandq_u8(vcgeq_u8(v, c_0), vcleq_u8(v, c_9));
        uint8x16_t ok_sym = vorrq_u8(vceqq_u8(v, c_plus), vceqq_u8(v, c_slash));
        uint8x16_t ok = vorrq_u8(vorrq_u8(ok_upper, ok_lower), vorrq_u8(ok_digit, ok_sym));
        if (vminvq_u8(ok) == 0) {
            return -1;
        }
        i += 16;
    }
#elif defined(FUTUREOX_HAVE_SSE2)
#if defined(FUTUREOX_HAVE_AVX2_DISPATCH)
    if (body >= 32 && __builtin_cpu_supports("avx2")) {
        int64_t advanced = base64_body_valid_avx2(buf, body);
        if (advanced < 0) {
            return -1;
        }
        i = (size_t)advanced;
    }
#endif
    const __m128i zero = _mm_setzero_si128();
    const __m128i c_A = _mm_set1_epi8('A'), c_Z = _mm_set1_epi8('Z');
    const __m128i c_a = _mm_set1_epi8('a'), c_z = _mm_set1_epi8('z');
    const __m128i c_0 = _mm_set1_epi8('0'), c_9 = _mm_set1_epi8('9');
    const __m128i c_plus = _mm_set1_epi8('+'), c_slash = _mm_set1_epi8('/');
    while (i + 16 <= body) {
        __m128i v = _mm_loadu_si128((const __m128i *)(buf + i));
        /* Unsigned range membership via saturating subtraction: byte in [lo,hi]
           iff subs_epu8(byte,hi)==0 && subs_epu8(lo,byte)==0. */
        __m128i ok_upper = _mm_and_si128(
            _mm_cmpeq_epi8(_mm_subs_epu8(v, c_Z), zero),
            _mm_cmpeq_epi8(_mm_subs_epu8(c_A, v), zero));
        __m128i ok_lower = _mm_and_si128(
            _mm_cmpeq_epi8(_mm_subs_epu8(v, c_z), zero),
            _mm_cmpeq_epi8(_mm_subs_epu8(c_a, v), zero));
        __m128i ok_digit = _mm_and_si128(
            _mm_cmpeq_epi8(_mm_subs_epu8(v, c_9), zero),
            _mm_cmpeq_epi8(_mm_subs_epu8(c_0, v), zero));
        __m128i ok_sym = _mm_or_si128(_mm_cmpeq_epi8(v, c_plus), _mm_cmpeq_epi8(v, c_slash));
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
