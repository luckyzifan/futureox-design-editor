#include <stddef.h>
#include <stdint.h>

#if defined(__aarch64__) || defined(_M_ARM64)
#include <arm_neon.h>
#define FUTUREOX_HAVE_NEON 1
#elif defined(__x86_64__) || defined(_M_X64)
#include <emmintrin.h>
#define FUTUREOX_HAVE_SSE2 1
#endif

static inline int is_plain_json_ascii(uint8_t b) {
    return b >= 0x20u && b < 0x80u && b != (uint8_t)'"' && b != (uint8_t)'\\';
}

size_t futureox_simd_json_plain_ascii_prefix(const uint8_t *buf, size_t len) {
    size_t i = 0;
#if defined(FUTUREOX_HAVE_NEON)
    const uint8x16_t v_min = vdupq_n_u8(0x20u);
    const uint8x16_t v_max = vdupq_n_u8(0x80u);
    const uint8x16_t v_quote = vdupq_n_u8((uint8_t)'"');
    const uint8x16_t v_slash = vdupq_n_u8((uint8_t)'\\');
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
    const __m128i v_quote = _mm_set1_epi8('"');
    const __m128i v_slash = _mm_set1_epi8('\\');
    const __m128i v_ctrl_bias = _mm_set1_epi8((char)0x80);
    const __m128i v_min_biased = _mm_set1_epi8((char)(0x20 - 0x80));
    const __m128i v_zero = _mm_setzero_si128();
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
            (void)v_zero;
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
