#include "cpu_features.h"
#include "sha1_hw.h"
#include <string.h>

#if defined(__aarch64__) || defined(_M_ARM64)
#if defined(_MSC_VER) && !defined(__clang__) && defined(_M_ARM64)
#include <arm64_neon.h>
#else
#include <arm_neon.h>
#endif
#define FUTUREOX_SHA1_ARM64 1
#if defined(__GNUC__) || defined(__clang__) || defined(_MSC_VER)
#define FUTUREOX_SHA1_ARM64_HARDWARE 1
#endif
#elif defined(__x86_64__) || defined(_M_X64)
#include <immintrin.h>
#define FUTUREOX_SHA1_X86_64 1
#endif

#define SHA1_K0 0x5a827999u
#define SHA1_K1 0x6ed9eba1u
#define SHA1_K2 0x8f1bbcdcu
#define SHA1_K3 0xca62c1d6u

static inline uint32_t rol32(uint32_t x, unsigned int n) {
    return (x << n) | (x >> (32u - n));
}

static inline uint32_t load_be32(const uint8_t p[4]) {
    return ((uint32_t)p[0] << 24) | ((uint32_t)p[1] << 16) |
           ((uint32_t)p[2] << 8) | (uint32_t)p[3];
}

static inline void store_be32(uint8_t p[4], uint32_t v) {
    p[0] = (uint8_t)(v >> 24);
    p[1] = (uint8_t)(v >> 16);
    p[2] = (uint8_t)(v >> 8);
    p[3] = (uint8_t)v;
}

static void sha1_blocks_scalar(uint32_t state[5], const uint8_t* data, size_t num_blocks) {
    for (size_t b = 0; b < num_blocks; ++b) {
        const uint8_t* blk = data + b * 64;
        uint32_t w[80];
        for (int i = 0; i < 16; ++i) {
            w[i] = load_be32(blk + i * 4);
        }
        for (int i = 16; i < 80; ++i) {
            w[i] = rol32(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
        }

        uint32_t a = state[0];
        uint32_t bb = state[1];
        uint32_t c = state[2];
        uint32_t d = state[3];
        uint32_t e = state[4];
        for (int i = 0; i < 80; ++i) {
            uint32_t f;
            uint32_t k;
            if (i < 20) {
                f = (bb & c) | ((~bb) & d);
                k = SHA1_K0;
            } else if (i < 40) {
                f = bb ^ c ^ d;
                k = SHA1_K1;
            } else if (i < 60) {
                f = (bb & c) | (bb & d) | (c & d);
                k = SHA1_K2;
            } else {
                f = bb ^ c ^ d;
                k = SHA1_K3;
            }
            const uint32_t temp = rol32(a, 5) + f + e + k + w[i];
            e = d;
            d = c;
            c = rol32(bb, 30);
            bb = a;
            a = temp;
        }
        state[0] += a;
        state[1] += bb;
        state[2] += c;
        state[3] += d;
        state[4] += e;
    }
}

#if defined(FUTUREOX_SHA1_ARM64_HARDWARE)
#if defined(__clang__)
__attribute__((target("crypto")))
#elif defined(__GNUC__)
__attribute__((target("+crypto")))
#endif
static void sha1_blocks_arm64(uint32_t state[5], const uint8_t* data, size_t num_blocks) {
    uint32x4_t abcd = vld1q_u32(state + 0);
    uint32_t e0 = state[4];
    const uint32x4_t k0 = vdupq_n_u32(SHA1_K0);
    const uint32x4_t k1 = vdupq_n_u32(SHA1_K1);
    const uint32x4_t k2 = vdupq_n_u32(SHA1_K2);
    const uint32x4_t k3 = vdupq_n_u32(SHA1_K3);

#define SHA1_ARM_ROUND4(fn, e_in, e_out, wk)          \
    do {                                              \
        (e_out) = vsha1h_u32(vgetq_lane_u32(abcd, 0)); \
        abcd = fn(abcd, (e_in), (wk));                \
    } while (0)

    for (size_t b = 0; b < num_blocks; ++b) {
        const uint8_t* blk = data + b * 64;
        const uint32x4_t abcd_saved = abcd;
        const uint32_t e0_saved = e0;
        uint32_t e1;

        uint32x4_t m0 = vreinterpretq_u32_u8(vrev32q_u8(vld1q_u8(blk + 0)));
        uint32x4_t m1 = vreinterpretq_u32_u8(vrev32q_u8(vld1q_u8(blk + 16)));
        uint32x4_t m2 = vreinterpretq_u32_u8(vrev32q_u8(vld1q_u8(blk + 32)));
        uint32x4_t m3 = vreinterpretq_u32_u8(vrev32q_u8(vld1q_u8(blk + 48)));

        uint32x4_t t0 = vaddq_u32(m0, k0);
        uint32x4_t t1 = vaddq_u32(m1, k0);

        // Rounds 0-3
        SHA1_ARM_ROUND4(vsha1cq_u32, e0, e1, t0);
        t0 = vaddq_u32(m2, k0);
        m0 = vsha1su0q_u32(m0, m1, m2);

        // Rounds 4-7
        SHA1_ARM_ROUND4(vsha1cq_u32, e1, e0, t1);
        t1 = vaddq_u32(m3, k0);
        m0 = vsha1su1q_u32(m0, m3);
        m1 = vsha1su0q_u32(m1, m2, m3);

        // Rounds 8-11
        SHA1_ARM_ROUND4(vsha1cq_u32, e0, e1, t0);
        t0 = vaddq_u32(m0, k0);
        m1 = vsha1su1q_u32(m1, m0);
        m2 = vsha1su0q_u32(m2, m3, m0);

        // Rounds 12-15
        SHA1_ARM_ROUND4(vsha1cq_u32, e1, e0, t1);
        t1 = vaddq_u32(m1, k1);
        m2 = vsha1su1q_u32(m2, m1);
        m3 = vsha1su0q_u32(m3, m0, m1);

        // Rounds 16-19
        SHA1_ARM_ROUND4(vsha1cq_u32, e0, e1, t0);
        t0 = vaddq_u32(m2, k1);
        m3 = vsha1su1q_u32(m3, m2);
        m0 = vsha1su0q_u32(m0, m1, m2);

        // Rounds 20-23
        SHA1_ARM_ROUND4(vsha1pq_u32, e1, e0, t1);
        t1 = vaddq_u32(m3, k1);
        m0 = vsha1su1q_u32(m0, m3);
        m1 = vsha1su0q_u32(m1, m2, m3);

        // Rounds 24-27
        SHA1_ARM_ROUND4(vsha1pq_u32, e0, e1, t0);
        t0 = vaddq_u32(m0, k1);
        m1 = vsha1su1q_u32(m1, m0);
        m2 = vsha1su0q_u32(m2, m3, m0);

        // Rounds 28-31
        SHA1_ARM_ROUND4(vsha1pq_u32, e1, e0, t1);
        t1 = vaddq_u32(m1, k1);
        m2 = vsha1su1q_u32(m2, m1);
        m3 = vsha1su0q_u32(m3, m0, m1);

        // Rounds 32-35
        SHA1_ARM_ROUND4(vsha1pq_u32, e0, e1, t0);
        t0 = vaddq_u32(m2, k2);
        m3 = vsha1su1q_u32(m3, m2);
        m0 = vsha1su0q_u32(m0, m1, m2);

        // Rounds 36-39
        SHA1_ARM_ROUND4(vsha1pq_u32, e1, e0, t1);
        t1 = vaddq_u32(m3, k2);
        m0 = vsha1su1q_u32(m0, m3);
        m1 = vsha1su0q_u32(m1, m2, m3);

        // Rounds 40-43
        SHA1_ARM_ROUND4(vsha1mq_u32, e0, e1, t0);
        t0 = vaddq_u32(m0, k2);
        m1 = vsha1su1q_u32(m1, m0);
        m2 = vsha1su0q_u32(m2, m3, m0);

        // Rounds 44-47
        SHA1_ARM_ROUND4(vsha1mq_u32, e1, e0, t1);
        t1 = vaddq_u32(m1, k2);
        m2 = vsha1su1q_u32(m2, m1);
        m3 = vsha1su0q_u32(m3, m0, m1);

        // Rounds 48-51
        SHA1_ARM_ROUND4(vsha1mq_u32, e0, e1, t0);
        t0 = vaddq_u32(m2, k2);
        m3 = vsha1su1q_u32(m3, m2);
        m0 = vsha1su0q_u32(m0, m1, m2);

        // Rounds 52-55
        SHA1_ARM_ROUND4(vsha1mq_u32, e1, e0, t1);
        t1 = vaddq_u32(m3, k3);
        m0 = vsha1su1q_u32(m0, m3);
        m1 = vsha1su0q_u32(m1, m2, m3);

        // Rounds 56-59
        SHA1_ARM_ROUND4(vsha1mq_u32, e0, e1, t0);
        t0 = vaddq_u32(m0, k3);
        m1 = vsha1su1q_u32(m1, m0);
        m2 = vsha1su0q_u32(m2, m3, m0);

        // Rounds 60-63
        SHA1_ARM_ROUND4(vsha1pq_u32, e1, e0, t1);
        t1 = vaddq_u32(m1, k3);
        m2 = vsha1su1q_u32(m2, m1);
        m3 = vsha1su0q_u32(m3, m0, m1);

        // Rounds 64-67
        SHA1_ARM_ROUND4(vsha1pq_u32, e0, e1, t0);
        t0 = vaddq_u32(m2, k3);
        m3 = vsha1su1q_u32(m3, m2);
        m0 = vsha1su0q_u32(m0, m1, m2);

        // Rounds 68-71
        SHA1_ARM_ROUND4(vsha1pq_u32, e1, e0, t1);
        t1 = vaddq_u32(m3, k3);
        m0 = vsha1su1q_u32(m0, m3);

        // Rounds 72-75
        SHA1_ARM_ROUND4(vsha1pq_u32, e0, e1, t0);

        // Rounds 76-79
        SHA1_ARM_ROUND4(vsha1pq_u32, e1, e0, t1);

        e0 += e0_saved;
        abcd = vaddq_u32(abcd, abcd_saved);
    }

#undef SHA1_ARM_ROUND4

    vst1q_u32(state + 0, abcd);
    state[4] = e0;
}
#endif

#if defined(FUTUREOX_SHA1_X86_64)
#if defined(__GNUC__) || defined(__clang__)
__attribute__((target("sha,sse4.1,ssse3")))
#endif
static void sha1_blocks_shani(uint32_t state[5], const uint8_t* data, size_t num_blocks) {
    const __m128i shuf_mask =
        _mm_set_epi64x(0x0001020304050607ULL, 0x08090A0B0C0D0E0FULL);
    __m128i abcd = _mm_set_epi32(
        (int)state[0], (int)state[1], (int)state[2], (int)state[3]);
    __m128i e0 = _mm_set_epi32((int)state[4], 0, 0, 0);

#define SHA1_X86_RNDS4(dst, src, wk, imm)          \
    do {                                            \
        (dst) = _mm_sha1rnds4_epu32(                \
            (src), _mm_sha1nexte_epu32((dst), (wk)), (imm)); \
    } while (0)

#define SHA1_X86_SCHEDULE(w0, w1, w2, w3) \
    _mm_sha1msg2_epu32(                   \
        _mm_xor_si128(_mm_sha1msg1_epu32((w0), (w1)), (w2)), (w3))

    for (size_t b = 0; b < num_blocks; ++b) {
        const uint8_t* blk = data + b * 64;
        __m128i w0 = _mm_shuffle_epi8(
            _mm_loadu_si128((const __m128i*)(const void*)(blk + 0)), shuf_mask);
        __m128i w1 = _mm_shuffle_epi8(
            _mm_loadu_si128((const __m128i*)(const void*)(blk + 16)), shuf_mask);
        __m128i w2 = _mm_shuffle_epi8(
            _mm_loadu_si128((const __m128i*)(const void*)(blk + 32)), shuf_mask);
        __m128i w3 = _mm_shuffle_epi8(
            _mm_loadu_si128((const __m128i*)(const void*)(blk + 48)), shuf_mask);
        __m128i w4;

        __m128i h0 = abcd;
        __m128i h1 = _mm_add_epi32(e0, w0);

        // Rounds 0-3
        h1 = _mm_sha1rnds4_epu32(h0, h1, 0);
        // Rounds 4-7
        SHA1_X86_RNDS4(h0, h1, w1, 0);
        // Rounds 8-11
        SHA1_X86_RNDS4(h1, h0, w2, 0);
        // Rounds 12-15
        SHA1_X86_RNDS4(h0, h1, w3, 0);
        // Rounds 16-19
        w4 = SHA1_X86_SCHEDULE(w0, w1, w2, w3);
        SHA1_X86_RNDS4(h1, h0, w4, 0);

        // Rounds 20-39
        w0 = SHA1_X86_SCHEDULE(w1, w2, w3, w4);
        SHA1_X86_RNDS4(h0, h1, w0, 1);
        w1 = SHA1_X86_SCHEDULE(w2, w3, w4, w0);
        SHA1_X86_RNDS4(h1, h0, w1, 1);
        w2 = SHA1_X86_SCHEDULE(w3, w4, w0, w1);
        SHA1_X86_RNDS4(h0, h1, w2, 1);
        w3 = SHA1_X86_SCHEDULE(w4, w0, w1, w2);
        SHA1_X86_RNDS4(h1, h0, w3, 1);
        w4 = SHA1_X86_SCHEDULE(w0, w1, w2, w3);
        SHA1_X86_RNDS4(h0, h1, w4, 1);

        // Rounds 40-59
        w0 = SHA1_X86_SCHEDULE(w1, w2, w3, w4);
        SHA1_X86_RNDS4(h1, h0, w0, 2);
        w1 = SHA1_X86_SCHEDULE(w2, w3, w4, w0);
        SHA1_X86_RNDS4(h0, h1, w1, 2);
        w2 = SHA1_X86_SCHEDULE(w3, w4, w0, w1);
        SHA1_X86_RNDS4(h1, h0, w2, 2);
        w3 = SHA1_X86_SCHEDULE(w4, w0, w1, w2);
        SHA1_X86_RNDS4(h0, h1, w3, 2);
        w4 = SHA1_X86_SCHEDULE(w0, w1, w2, w3);
        SHA1_X86_RNDS4(h1, h0, w4, 2);

        // Rounds 60-79
        w0 = SHA1_X86_SCHEDULE(w1, w2, w3, w4);
        SHA1_X86_RNDS4(h0, h1, w0, 3);
        w1 = SHA1_X86_SCHEDULE(w2, w3, w4, w0);
        SHA1_X86_RNDS4(h1, h0, w1, 3);
        w2 = SHA1_X86_SCHEDULE(w3, w4, w0, w1);
        SHA1_X86_RNDS4(h0, h1, w2, 3);
        w3 = SHA1_X86_SCHEDULE(w4, w0, w1, w2);
        SHA1_X86_RNDS4(h1, h0, w3, 3);
        w4 = SHA1_X86_SCHEDULE(w0, w1, w2, w3);
        SHA1_X86_RNDS4(h0, h1, w4, 3);

        abcd = _mm_add_epi32(abcd, h0);
        e0 = _mm_sha1nexte_epu32(h1, e0);
    }

#undef SHA1_X86_SCHEDULE
#undef SHA1_X86_RNDS4

    state[0] = (uint32_t)_mm_extract_epi32(abcd, 3);
    state[1] = (uint32_t)_mm_extract_epi32(abcd, 2);
    state[2] = (uint32_t)_mm_extract_epi32(abcd, 1);
    state[3] = (uint32_t)_mm_extract_epi32(abcd, 0);
    state[4] = (uint32_t)_mm_extract_epi32(e0, 3);
}
#endif

int futureox_sha1_hw_supported(void) {
    const uint64_t features = futureox_cpu_features();
#if defined(FUTUREOX_SHA1_ARM64)
    return (features & FUTUREOX_CPU_ARM_SHA1) != 0u ? 1 : 0;
#elif defined(FUTUREOX_SHA1_X86_64)
    const uint64_t required =
        FUTUREOX_CPU_X86_SHA | FUTUREOX_CPU_X86_SSSE3 | FUTUREOX_CPU_X86_SSE41;
    return (features & required) == required ? 1 : 0;
#else
    (void)features;
    return 0;
#endif
}

static void sha1_blocks_dispatch(
    uint32_t state[5],
    const uint8_t* data,
    size_t num_blocks,
    int use_hw
) {
#if defined(FUTUREOX_SHA1_ARM64_HARDWARE)
    if (use_hw) {
        sha1_blocks_arm64(state, data, num_blocks);
    } else {
        sha1_blocks_scalar(state, data, num_blocks);
    }
#elif defined(FUTUREOX_SHA1_X86_64)
    if (use_hw) {
        sha1_blocks_shani(state, data, num_blocks);
    } else {
        sha1_blocks_scalar(state, data, num_blocks);
    }
#else
    (void)use_hw;
    sha1_blocks_scalar(state, data, num_blocks);
#endif
}

static void sha1_compute_impl(
    const uint8_t* data,
    size_t len,
    uint8_t out20[20],
    int allow_hw
) {
    if (out20 == NULL) {
        return;
    }
    if (data == NULL && len != 0u) {
        return;
    }
    uint32_t state[5] = {
        0x67452301u, 0xefcdab89u, 0x98badcfeu, 0x10325476u, 0xc3d2e1f0u
    };

    const int use_hw = allow_hw && futureox_sha1_hw_supported();
    const size_t full_blocks = len / 64u;
    if (full_blocks > 0u) {
        sha1_blocks_dispatch(state, data, full_blocks, use_hw);
    }

    const size_t rem = len - full_blocks * 64u;
    uint8_t tail[128];
    memset(tail, 0, sizeof(tail));
    if (rem > 0u) {
        memcpy(tail, data + full_blocks * 64u, rem);
    }
    tail[rem] = 0x80u;

    const size_t tail_blocks = (rem < 56u) ? 1u : 2u;
    const uint64_t bit_len = (uint64_t)len * 8u;
    uint8_t* len_dst = tail + tail_blocks * 64u - 8u;
    store_be32(len_dst + 0, (uint32_t)(bit_len >> 32));
    store_be32(len_dst + 4, (uint32_t)(bit_len & 0xFFFFFFFFu));

    sha1_blocks_dispatch(state, tail, tail_blocks, use_hw);

    for (int i = 0; i < 5; ++i) {
        store_be32(out20 + i * 4, state[i]);
    }
}

void futureox_sha1_scalar(const uint8_t* data, size_t len, uint8_t out20[20]) {
    sha1_compute_impl(data, len, out20, 0);
}

void futureox_sha1_digest(const uint8_t* data, size_t len, uint8_t out20[20]) {
    sha1_compute_impl(data, len, out20, 1);
}
