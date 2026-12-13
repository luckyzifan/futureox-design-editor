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

static const uint8_t FUTUREOX_B64_ENCODE_TABLE[65] =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

static inline int is_plain_json_ascii(uint8_t b) {
    return b >= 0x20u && b < 0x80u && b != (uint8_t)'"' && b != (uint8_t)'\\';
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

__attribute__((target("avx2")))
static int64_t base64_decode_quads_avx2(
    const uint8_t *src,
    size_t quads_bytes,
    uint8_t *dst,
    size_t *out_written
) {
    size_t i = 0;
    size_t out = 0;
    const __m256i zero = _mm256_setzero_si256();
    const __m256i c_A = _mm256_set1_epi8('A'), c_Z = _mm256_set1_epi8('Z');
    const __m256i c_a = _mm256_set1_epi8('a'), c_z = _mm256_set1_epi8('z');
    const __m256i c_0 = _mm256_set1_epi8('0'), c_9 = _mm256_set1_epi8('9');
    const __m256i c_plus = _mm256_set1_epi8('+'), c_slash = _mm256_set1_epi8('/');
    const __m256i off_up = _mm256_set1_epi8((char)(256 - 65));
    const __m256i off_lo = _mm256_set1_epi8((char)(256 - 71));
    const __m256i off_di = _mm256_set1_epi8(4);
    const __m256i off_pl = _mm256_set1_epi8(19);
    const __m256i off_sl = _mm256_set1_epi8(16);
    uint8_t s[32];
    while (i + 32 <= quads_bytes) {
        __m256i v = _mm256_loadu_si256((const __m256i *)(src + i));
        __m256i m_up = _mm256_and_si256(
            _mm256_cmpeq_epi8(_mm256_subs_epu8(v, c_Z), zero),
            _mm256_cmpeq_epi8(_mm256_subs_epu8(c_A, v), zero));
        __m256i m_lo = _mm256_and_si256(
            _mm256_cmpeq_epi8(_mm256_subs_epu8(v, c_z), zero),
            _mm256_cmpeq_epi8(_mm256_subs_epu8(c_a, v), zero));
        __m256i m_di = _mm256_and_si256(
            _mm256_cmpeq_epi8(_mm256_subs_epu8(v, c_9), zero),
            _mm256_cmpeq_epi8(_mm256_subs_epu8(c_0, v), zero));
        __m256i m_pl = _mm256_cmpeq_epi8(v, c_plus);
        __m256i m_sl = _mm256_cmpeq_epi8(v, c_slash);
        __m256i ok = _mm256_or_si256(
            _mm256_or_si256(m_up, m_lo),
            _mm256_or_si256(m_di, _mm256_or_si256(m_pl, m_sl)));
        if ((uint32_t)_mm256_movemask_epi8(ok) != 0xFFFFFFFFu) {
            return -1;
        }
        __m256i delta = _mm256_or_si256(
            _mm256_or_si256(_mm256_and_si256(m_up, off_up), _mm256_and_si256(m_lo, off_lo)),
            _mm256_or_si256(_mm256_and_si256(m_di, off_di),
                            _mm256_or_si256(_mm256_and_si256(m_pl, off_pl),
                                            _mm256_and_si256(m_sl, off_sl))));
        _mm256_storeu_si256((__m256i *)s, _mm256_add_epi8(v, delta));
        for (size_t q = 0; q < 32; q += 4) {
            uint32_t acc = ((uint32_t)s[q] << 18) |
                           ((uint32_t)s[q + 1] << 12) |
                           ((uint32_t)s[q + 2] << 6) |
                           (uint32_t)s[q + 3];
            dst[out] = (uint8_t)(acc >> 16);
            dst[out + 1] = (uint8_t)(acc >> 8);
            dst[out + 2] = (uint8_t)acc;
            out += 3;
        }
        i += 32;
    }
    *out_written = out;
    return (int64_t)i;
}

__attribute__((target("avx2")))
static size_t base64_encode_blocks_avx2(
    const uint8_t *src,
    size_t src_len,
    uint8_t *dst,
    size_t *out_written
) {
    size_t i = 0;
    size_t out = 0;
    const __m256i lut_offset = _mm256_setr_epi8(
        71, -4, -4, -4, -4, -4, -4, -4, -4, -4, -4, -19, -16, 65, 0, 0,
        71, -4, -4, -4, -4, -4, -4, -4, -4, -4, -4, -19, -16, 65, 0, 0
    );
    const __m256i c_51 = _mm256_set1_epi8(51);
    const __m256i c_25 = _mm256_set1_epi8(25);
    const __m256i c_13 = _mm256_set1_epi8(13);
    const __m256i zero = _mm256_setzero_si256();
    uint8_t sextets[32];
    while (i + 24 <= src_len) {
        for (size_t k = 0, q = 0; k < 24; k += 3, q += 4) {
            uint32_t b0 = src[i + k], b1 = src[i + k + 1], b2 = src[i + k + 2];
            sextets[q] = (uint8_t)(b0 >> 2);
            sextets[q + 1] = (uint8_t)(((b0 & 0x03u) << 4) | (b1 >> 4));
            sextets[q + 2] = (uint8_t)(((b1 & 0x0Fu) << 2) | (b2 >> 6));
            sextets[q + 3] = (uint8_t)(b2 & 0x3Fu);
        }
        __m256i s = _mm256_loadu_si256((const __m256i *)sextets);
        __m256i idx = _mm256_subs_epu8(s, c_51);
        __m256i lt_26 = _mm256_cmpeq_epi8(_mm256_subs_epu8(s, c_25), zero);
        idx = _mm256_add_epi8(idx, _mm256_and_si256(lt_26, c_13));
        __m256i ascii = _mm256_add_epi8(s, _mm256_shuffle_epi8(lut_offset, idx));
        _mm256_storeu_si256((__m256i *)(dst + out), ascii);
        i += 24;
        out += 32;
    }
    *out_written = out;
    return i;
}

__attribute__((target("avx2")))
static int32_t rgba8_is_fully_opaque_avx2(const uint8_t *rgba, size_t byte_len) {
    size_t i = 0;
    const __m256i alpha_mask = _mm256_set1_epi32((int)0xFF000000u);
    while (i + 32 <= byte_len) {
        __m256i v = _mm256_loadu_si256((const __m256i *)(rgba + i));
        __m256i masked = _mm256_and_si256(v, alpha_mask);
        __m256i eq = _mm256_cmpeq_epi32(masked, alpha_mask);
        if ((uint32_t)_mm256_movemask_epi8(eq) != 0xFFFFFFFFu) {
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

#if defined(FUTUREOX_HAVE_NEON)
static inline uint8x16_t neon_base64_sextets(uint8x16_t v, uint8x16_t *valid_acc) {
    const uint8x16_t m_up = vandq_u8(vcgeq_u8(v, vdupq_n_u8('A')), vcleq_u8(v, vdupq_n_u8('Z')));
    const uint8x16_t m_lo = vandq_u8(vcgeq_u8(v, vdupq_n_u8('a')), vcleq_u8(v, vdupq_n_u8('z')));
    const uint8x16_t m_di = vandq_u8(vcgeq_u8(v, vdupq_n_u8('0')), vcleq_u8(v, vdupq_n_u8('9')));
    const uint8x16_t m_pl = vceqq_u8(v, vdupq_n_u8('+'));
    const uint8x16_t m_sl = vceqq_u8(v, vdupq_n_u8('/'));
    const uint8x16_t ok = vorrq_u8(vorrq_u8(m_up, m_lo), vorrq_u8(m_di, vorrq_u8(m_pl, m_sl)));
    *valid_acc = vandq_u8(*valid_acc, ok);
    const uint8x16_t off = vorrq_u8(
        vorrq_u8(vandq_u8(m_up, vdupq_n_u8((uint8_t)(256u - 65u))),
                 vandq_u8(m_lo, vdupq_n_u8((uint8_t)(256u - 71u)))),
        vorrq_u8(vandq_u8(m_di, vdupq_n_u8(4u)),
                 vorrq_u8(vandq_u8(m_pl, vdupq_n_u8(19u)),
                          vandq_u8(m_sl, vdupq_n_u8(16u)))));
    return vaddq_u8(v, off);
}
#endif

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
    while (i + 64 <= full_quads_end) {
        uint8x16x4_t in = vld4q_u8(src + i);
        uint8x16_t valid = vdupq_n_u8(0xFFu);
        uint8x16_t s0 = neon_base64_sextets(in.val[0], &valid);
        uint8x16_t s1 = neon_base64_sextets(in.val[1], &valid);
        uint8x16_t s2 = neon_base64_sextets(in.val[2], &valid);
        uint8x16_t s3 = neon_base64_sextets(in.val[3], &valid);
        if (vminvq_u8(valid) == 0) {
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
    if (full_quads_end >= 32 && __builtin_cpu_supports("avx2")) {
        int64_t advanced = base64_decode_quads_avx2(src, full_quads_end, dst, &out);
        if (advanced < 0) {
            return -1;
        }
        i = (size_t)advanced;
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
        uint8_t s[16];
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
    if (src_len >= 24 && __builtin_cpu_supports("avx2")) {
        i = base64_encode_blocks_avx2(src, src_len, dst, &out);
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
    if ((byte_len & 3u) != 0) {
        return 0;
    }
    size_t i = 0;
#if defined(FUTUREOX_HAVE_NEON)
    while (i + 64 <= byte_len) {
        uint8x16x4_t px = vld4q_u8(rgba + i);
        if (vminvq_u8(px.val[3]) != 0xFFu) {
            return 0;
        }
        i += 64;
    }
#elif defined(FUTUREOX_HAVE_SSE2) && (defined(_WIN32) || defined(__x86_64__) || defined(_M_X64))
#if defined(FUTUREOX_HAVE_AVX2_DISPATCH)
    if (byte_len >= 32 && __builtin_cpu_supports("avx2")) {
        return rgba8_is_fully_opaque_avx2(rgba, byte_len);
    }
#endif
    {
        const __m128i alpha_mask = _mm_set1_epi32((int)0xFF000000u);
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
}
