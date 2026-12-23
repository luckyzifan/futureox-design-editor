#include "cpu_features.h"
#include "sha256_hw.h"
#include <string.h>

#if defined(__aarch64__) || defined(_M_ARM64)
#if defined(_MSC_VER) && !defined(__clang__) && defined(_M_ARM64)
#include <arm64_neon.h>
#else
#include <arm_neon.h>
#endif
#if defined(__APPLE__)
#include <sys/sysctl.h>
#elif defined(__linux__)
#include <sys/auxv.h>
#ifndef HWCAP_SHA2
#define HWCAP_SHA2 (1UL << 6)
#endif
#elif defined(_WIN32)
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#ifndef PF_ARM_V8_CRYPTO_INSTRUCTIONS_AVAILABLE
#define PF_ARM_V8_CRYPTO_INSTRUCTIONS_AVAILABLE 30
#endif
#endif
#define FUTUREOX_SHA256_ARM64 1
#if defined(__GNUC__) || defined(__clang__) || defined(_MSC_VER)
#define FUTUREOX_SHA256_ARM64_HARDWARE 1
#endif
#elif defined(__x86_64__) || defined(_M_X64)
#include <immintrin.h>
#if defined(__GNUC__) || defined(__clang__)
#include <cpuid.h>
#elif defined(_MSC_VER)
#include <intrin.h>
#endif
#define FUTUREOX_SHA256_X86_64 1
#endif

static const uint32_t K256[64] = {
    0x428a2f98u, 0x71374491u, 0xb5c0fbcfu, 0xe9b5dba5u,
    0x3956c25bu, 0x59f111f1u, 0x923f82a4u, 0xab1c5ed5u,
    0xd807aa98u, 0x12835b01u, 0x243185beu, 0x550c7dc3u,
    0x72be5d74u, 0x80deb1feu, 0x9bdc06a7u, 0xc19bf174u,
    0xe49b69c1u, 0xefbe4786u, 0x0fc19dc6u, 0x240ca1ccu,
    0x2de92c6fu, 0x4a7484aau, 0x5cb0a9dcu, 0x76f988dau,
    0x983e5152u, 0xa831c66du, 0xb00327c8u, 0xbf597fc7u,
    0xc6e00bf3u, 0xd5a79147u, 0x06ca6351u, 0x14292967u,
    0x27b70a85u, 0x2e1b2138u, 0x4d2c6dfcu, 0x53380d13u,
    0x650a7354u, 0x766a0abbu, 0x81c2c92eu, 0x92722c85u,
    0xa2bfe8a1u, 0xa81a664bu, 0xc24b8b70u, 0xc76c51a3u,
    0xd192e819u, 0xd6990624u, 0xf40e3585u, 0x106aa070u,
    0x19a4c116u, 0x1e376c08u, 0x2748774cu, 0x34b0bcb5u,
    0x391c0cb3u, 0x4ed8aa4au, 0x5b9cca4fu, 0x682e6ff3u,
    0x748f82eeu, 0x78a5636fu, 0x84c87814u, 0x8cc70208u,
    0x90befffau, 0xa4506cebu, 0xbef9a3f7u, 0xc67178f2u
};

static inline uint32_t rotr32(uint32_t x, unsigned int n) {
    return (x >> n) | (x << (32u - n));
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

static inline uint32_t sha256_sigma0(uint32_t x) {
    return rotr32(x, 7) ^ rotr32(x, 18) ^ (x >> 3);
}

static inline uint32_t sha256_sigma1(uint32_t x) {
    return rotr32(x, 17) ^ rotr32(x, 19) ^ (x >> 10);
}

static void sha256_compress_words(uint32_t state[8], const uint32_t w[64]) {
    uint32_t a = state[0], bb = state[1], c = state[2], d = state[3];
    uint32_t e = state[4], f = state[5], g = state[6], h = state[7];
    for (int i = 0; i < 64; ++i) {
        const uint32_t S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
        const uint32_t ch = (e & f) ^ ((~e) & g);
        const uint32_t temp1 = h + S1 + ch + K256[i] + w[i];
        const uint32_t S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
        const uint32_t maj = (a & bb) ^ (a & c) ^ (bb & c);
        const uint32_t temp2 = S0 + maj;
        h = g;
        g = f;
        f = e;
        e = d + temp1;
        d = c;
        c = bb;
        bb = a;
        a = temp1 + temp2;
    }
    state[0] += a;
    state[1] += bb;
    state[2] += c;
    state[3] += d;
    state[4] += e;
    state[5] += f;
    state[6] += g;
    state[7] += h;
}

static void sha256_blocks_scalar(uint32_t state[8], const uint8_t* data, size_t num_blocks) {
    for (size_t b = 0; b < num_blocks; ++b) {
        const uint8_t* blk = data + b * 64;
        uint32_t w[64];
        for (int i = 0; i < 16; ++i) {
            w[i] = load_be32(blk + i * 4);
        }
        for (int i = 16; i < 64; ++i) {
            w[i] = w[i - 16] + sha256_sigma0(w[i - 15]) + w[i - 7] + sha256_sigma1(w[i - 2]);
        }
        sha256_compress_words(state, w);
    }
}

// Exact legacy x86 SHA-NI message schedule bug (#2907): SHA256MSG1 advanced
// MSGPREV before ALIGNR consumed it, adding sigma0 to the W[t-7..t-5] lanes.
static void sha256_blocks_legacy_shani(
    uint32_t state[8],
    const uint8_t* data,
    size_t num_blocks
) {
    for (size_t b = 0; b < num_blocks; ++b) {
        const uint8_t* blk = data + b * 64;
        uint32_t w[64];
        for (int i = 0; i < 16; ++i) {
            w[i] = load_be32(blk + i * 4);
        }
        for (size_t n = 16; n < 56; n += 4) {
            const uint32_t p0 = w[n - 16] + sha256_sigma0(w[n - 15]);
            const uint32_t p1 = w[n - 15] + sha256_sigma0(w[n - 14]);
            const uint32_t p2 = w[n - 14] + sha256_sigma0(w[n - 13]);
            const uint32_t p3 = w[n - 13] + sha256_sigma0(w[n - 12]);
            w[n] = p0 + w[n - 7] + sha256_sigma0(w[n - 6]) + sha256_sigma1(w[n - 2]);
            w[n + 1] = p1 + w[n - 6] + sha256_sigma0(w[n - 5]) + sha256_sigma1(w[n - 1]);
            w[n + 2] = p2 + w[n - 5] + sha256_sigma0(w[n - 4]) + sha256_sigma1(w[n]);
            w[n + 3] = p3 + w[n - 4] + sha256_sigma1(w[n + 1]);
        }
        for (size_t i = 56; i < 64; ++i) {
            w[i] = w[i - 16] + sha256_sigma0(w[i - 15]) + w[i - 7] + sha256_sigma1(w[i - 2]);
        }
        sha256_compress_words(state, w);
    }
}

#if defined(FUTUREOX_SHA256_ARM64_HARDWARE)
#if defined(__clang__)
__attribute__((target("crypto")))
#elif defined(__GNUC__)
__attribute__((target("+crypto")))
#endif
static void sha256_blocks_arm64(uint32_t state[8], const uint8_t* data, size_t num_blocks) {
    uint32x4_t abcd = vld1q_u32(state + 0);
    uint32x4_t efgh = vld1q_u32(state + 4);

    for (size_t b = 0; b < num_blocks; ++b) {
        const uint8_t* blk = data + b * 64;
        const uint32x4_t abcd_save = abcd;
        const uint32x4_t efgh_save = efgh;

        uint32x4_t s0 = vreinterpretq_u32_u8(vrev32q_u8(vld1q_u8(blk + 0)));
        uint32x4_t s1 = vreinterpretq_u32_u8(vrev32q_u8(vld1q_u8(blk + 16)));
        uint32x4_t s2 = vreinterpretq_u32_u8(vrev32q_u8(vld1q_u8(blk + 32)));
        uint32x4_t s3 = vreinterpretq_u32_u8(vrev32q_u8(vld1q_u8(blk + 48)));

        for (int r = 0; r < 12; r += 4) {
            uint32x4_t wk, tmp;

            wk = vaddq_u32(s0, vld1q_u32(K256 + r * 4 + 0));
            tmp = abcd;
            abcd = vsha256hq_u32(abcd, efgh, wk);
            efgh = vsha256h2q_u32(efgh, tmp, wk);
            s0 = vsha256su1q_u32(vsha256su0q_u32(s0, s1), s2, s3);

            wk = vaddq_u32(s1, vld1q_u32(K256 + r * 4 + 4));
            tmp = abcd;
            abcd = vsha256hq_u32(abcd, efgh, wk);
            efgh = vsha256h2q_u32(efgh, tmp, wk);
            s1 = vsha256su1q_u32(vsha256su0q_u32(s1, s2), s3, s0);

            wk = vaddq_u32(s2, vld1q_u32(K256 + r * 4 + 8));
            tmp = abcd;
            abcd = vsha256hq_u32(abcd, efgh, wk);
            efgh = vsha256h2q_u32(efgh, tmp, wk);
            s2 = vsha256su1q_u32(vsha256su0q_u32(s2, s3), s0, s1);

            wk = vaddq_u32(s3, vld1q_u32(K256 + r * 4 + 12));
            tmp = abcd;
            abcd = vsha256hq_u32(abcd, efgh, wk);
            efgh = vsha256h2q_u32(efgh, tmp, wk);
            s3 = vsha256su1q_u32(vsha256su0q_u32(s3, s0), s1, s2);
        }

        uint32x4_t wk, tmp;
        wk = vaddq_u32(s0, vld1q_u32(K256 + 48));
        tmp = abcd;
        abcd = vsha256hq_u32(abcd, efgh, wk);
        efgh = vsha256h2q_u32(efgh, tmp, wk);

        wk = vaddq_u32(s1, vld1q_u32(K256 + 52));
        tmp = abcd;
        abcd = vsha256hq_u32(abcd, efgh, wk);
        efgh = vsha256h2q_u32(efgh, tmp, wk);

        wk = vaddq_u32(s2, vld1q_u32(K256 + 56));
        tmp = abcd;
        abcd = vsha256hq_u32(abcd, efgh, wk);
        efgh = vsha256h2q_u32(efgh, tmp, wk);

        wk = vaddq_u32(s3, vld1q_u32(K256 + 60));
        tmp = abcd;
        abcd = vsha256hq_u32(abcd, efgh, wk);
        efgh = vsha256h2q_u32(efgh, tmp, wk);

        abcd = vaddq_u32(abcd, abcd_save);
        efgh = vaddq_u32(efgh, efgh_save);
    }

    vst1q_u32(state + 0, abcd);
    vst1q_u32(state + 4, efgh);
}
#endif

#if defined(FUTUREOX_SHA256_X86_64)
#if defined(__GNUC__) || defined(__clang__)
__attribute__((target("sha,sse4.1,ssse3")))
#endif
static void sha256_blocks_shani(uint32_t state[8], const uint8_t* data, size_t num_blocks) {
    const __m128i shuf_mask =
        _mm_set_epi64x(0x0c0d0e0f08090a0bULL, 0x0405060700010203ULL);

    // Load `[A, B, C, D]` and `[E, F, G, H]` into SHA-NI `[F, E, B, A]` & `[H, G, D, C]` layout.
    __m128i tmp0 = _mm_loadu_si128((const __m128i*)(state + 0)); // [A, B, C, D]
    __m128i tmp1 = _mm_loadu_si128((const __m128i*)(state + 4)); // [E, F, G, H]
    tmp0 = _mm_shuffle_epi32(tmp0, 0xB1);                        // [B, A, D, C]
    tmp1 = _mm_shuffle_epi32(tmp1, 0x1B);                        // [H, G, F, E]
    __m128i state0 = _mm_alignr_epi8(tmp0, tmp1, 8);             // [F, E, B, A]
    __m128i state1 = _mm_blend_epi16(tmp1, tmp0, 0xF0);          // [H, G, D, C]

    for (size_t b = 0; b < num_blocks; ++b) {
        const uint8_t* blk = data + b * 64;
        const __m128i abef_save = state0;
        const __m128i cdgh_save = state1;

        __m128i ms0 = _mm_shuffle_epi8(_mm_loadu_si128((const __m128i*)(blk + 0)), shuf_mask);
        __m128i ms1 = _mm_shuffle_epi8(_mm_loadu_si128((const __m128i*)(blk + 16)), shuf_mask);
        __m128i ms2 = _mm_shuffle_epi8(_mm_loadu_si128((const __m128i*)(blk + 32)), shuf_mask);
        __m128i ms3 = _mm_shuffle_epi8(_mm_loadu_si128((const __m128i*)(blk + 48)), shuf_mask);
        __m128i msg;

        // The align step needs W[t-7] from the unmodified previous quartet.
        // Consume it before MSG1 advances that same register for a later round.
#define FUTUREOX_SHANI_ROUND4(ms_cur, ms_next, ms_prev, k_off) \
    do {                                                                            \
        msg = _mm_add_epi32((ms_cur), _mm_loadu_si128((const __m128i*)(K256 + (k_off)))); \
        state1 = _mm_sha256rnds2_epu32(state1, state0, msg);                        \
        msg = _mm_shuffle_epi32(msg, 0x0E);                                         \
        state0 = _mm_sha256rnds2_epu32(state0, state1, msg);                        \
        (ms_next) = _mm_add_epi32((ms_next), _mm_alignr_epi8((ms_cur), (ms_prev), 4));    \
        (ms_next) = _mm_sha256msg2_epu32((ms_next), (ms_cur));                            \
        (ms_prev) = _mm_sha256msg1_epu32((ms_prev), (ms_cur));                            \
    } while (0)

        // Rounds 0..3
        msg = _mm_add_epi32(ms0, _mm_loadu_si128((const __m128i*)(K256 + 0)));
        state1 = _mm_sha256rnds2_epu32(state1, state0, msg);
        msg = _mm_shuffle_epi32(msg, 0x0E);
        state0 = _mm_sha256rnds2_epu32(state0, state1, msg);

        // Rounds 4..7
        msg = _mm_add_epi32(ms1, _mm_loadu_si128((const __m128i*)(K256 + 4)));
        state1 = _mm_sha256rnds2_epu32(state1, state0, msg);
        msg = _mm_shuffle_epi32(msg, 0x0E);
        state0 = _mm_sha256rnds2_epu32(state0, state1, msg);
        ms0 = _mm_sha256msg1_epu32(ms0, ms1);

        // Rounds 8..11
        msg = _mm_add_epi32(ms2, _mm_loadu_si128((const __m128i*)(K256 + 8)));
        state1 = _mm_sha256rnds2_epu32(state1, state0, msg);
        msg = _mm_shuffle_epi32(msg, 0x0E);
        state0 = _mm_sha256rnds2_epu32(state0, state1, msg);
        ms1 = _mm_sha256msg1_epu32(ms1, ms2);

        // Rounds 12..51
        FUTUREOX_SHANI_ROUND4(ms3, ms0, ms2, 12);
        FUTUREOX_SHANI_ROUND4(ms0, ms1, ms3, 16);
        FUTUREOX_SHANI_ROUND4(ms1, ms2, ms0, 20);
        FUTUREOX_SHANI_ROUND4(ms2, ms3, ms1, 24);
        FUTUREOX_SHANI_ROUND4(ms3, ms0, ms2, 28);
        FUTUREOX_SHANI_ROUND4(ms0, ms1, ms3, 32);
        FUTUREOX_SHANI_ROUND4(ms1, ms2, ms0, 36);
        FUTUREOX_SHANI_ROUND4(ms2, ms3, ms1, 40);
        FUTUREOX_SHANI_ROUND4(ms3, ms0, ms2, 44);
        FUTUREOX_SHANI_ROUND4(ms0, ms1, ms3, 48);

        // Rounds 52..55 (msg2 for ms2, no further msg1 needed after ms3)
        msg = _mm_add_epi32(ms1, _mm_loadu_si128((const __m128i*)(K256 + 52)));
        state1 = _mm_sha256rnds2_epu32(state1, state0, msg);
        msg = _mm_shuffle_epi32(msg, 0x0E);
        state0 = _mm_sha256rnds2_epu32(state0, state1, msg);
        ms2 = _mm_add_epi32(ms2, _mm_alignr_epi8(ms1, ms0, 4));
        ms2 = _mm_sha256msg2_epu32(ms2, ms1);

        // Rounds 56..59
        msg = _mm_add_epi32(ms2, _mm_loadu_si128((const __m128i*)(K256 + 56)));
        state1 = _mm_sha256rnds2_epu32(state1, state0, msg);
        msg = _mm_shuffle_epi32(msg, 0x0E);
        state0 = _mm_sha256rnds2_epu32(state0, state1, msg);
        ms3 = _mm_add_epi32(ms3, _mm_alignr_epi8(ms2, ms1, 4));
        ms3 = _mm_sha256msg2_epu32(ms3, ms2);

        // Rounds 60..63
        msg = _mm_add_epi32(ms3, _mm_loadu_si128((const __m128i*)(K256 + 60)));
        state1 = _mm_sha256rnds2_epu32(state1, state0, msg);
        msg = _mm_shuffle_epi32(msg, 0x0E);
        state0 = _mm_sha256rnds2_epu32(state0, state1, msg);

#undef FUTUREOX_SHANI_ROUND4

        state0 = _mm_add_epi32(state0, abef_save);
        state1 = _mm_add_epi32(state1, cdgh_save);
    }

    tmp0 = _mm_shuffle_epi32(state0, 0x1B);             // [A, B, E, F]
    tmp1 = _mm_shuffle_epi32(state1, 0xB1);             // [D, C, H, G]
    const __m128i abcd = _mm_blend_epi16(tmp0, tmp1, 0xF0); // [A, B, C, D]
    const __m128i efgh = _mm_alignr_epi8(tmp1, tmp0, 8);    // [E, F, G, H]
    _mm_storeu_si128((__m128i*)(state + 0), abcd);
    _mm_storeu_si128((__m128i*)(state + 4), efgh);
}
#endif

int futureox_sha256_hw_supported(void) {
    const uint64_t features = futureox_cpu_features();
#if defined(FUTUREOX_SHA256_ARM64)
    return (features & FUTUREOX_CPU_ARM_SHA2) != 0u ? 1 : 0;
#elif defined(FUTUREOX_SHA256_X86_64)
    const uint64_t required =
        FUTUREOX_CPU_X86_SHA | FUTUREOX_CPU_X86_SSSE3 | FUTUREOX_CPU_X86_SSE41;
    return (features & required) == required ? 1 : 0;
#else
    (void)features;
    return 0;
#endif
}

// Single block dispatch shared by the one-shot digest and the streaming state
// API: hardware rounds when allowed and detected, otherwise the C11 scalar path.
static void sha256_blocks_dispatch(
    uint32_t state[8],
    const uint8_t* data,
    size_t num_blocks,
    int use_hw
) {
#if defined(FUTUREOX_SHA256_ARM64_HARDWARE)
    if (use_hw) {
        sha256_blocks_arm64(state, data, num_blocks);
    } else {
        sha256_blocks_scalar(state, data, num_blocks);
    }
#elif defined(FUTUREOX_SHA256_X86_64)
    if (use_hw) {
        sha256_blocks_shani(state, data, num_blocks);
    } else {
        sha256_blocks_scalar(state, data, num_blocks);
    }
#else
    (void)use_hw;
    sha256_blocks_scalar(state, data, num_blocks);
#endif
}

static void sha256_compute_impl(
    const uint8_t* data,
    size_t len,
    uint8_t out32[32],
    int allow_hw,
    int legacy_shani
) {
    uint32_t state[8] = {
        0x6a09e667u, 0xbb67ae85u, 0x3c6ef372u, 0xa54ff53au,
        0x510e527fu, 0x9b05688cu, 0x1f83d9abu, 0x5be0cd19u
    };

    const int use_hw = allow_hw && futureox_sha256_hw_supported();
    const size_t full_blocks = len / 64;
    if (full_blocks > 0 && data != NULL) {
        if (legacy_shani) {
            sha256_blocks_legacy_shani(state, data, full_blocks);
        } else {
            sha256_blocks_dispatch(state, data, full_blocks, use_hw);
        }
    }

    const size_t rem = len - full_blocks * 64;
    uint8_t tail[128];
    memset(tail, 0, sizeof(tail));
    if (rem > 0 && data != NULL) {
        memcpy(tail, data + full_blocks * 64, rem);
    }
    tail[rem] = 0x80u;

    const size_t tail_blocks = (rem < 56) ? 1u : 2u;
    const uint64_t bit_len = (uint64_t)len * 8u;
    uint8_t* len_dst = tail + tail_blocks * 64 - 8;
    store_be32(len_dst + 0, (uint32_t)(bit_len >> 32));
    store_be32(len_dst + 4, (uint32_t)(bit_len & 0xFFFFFFFFu));

    if (legacy_shani) {
        sha256_blocks_legacy_shani(state, tail, tail_blocks);
    } else {
        sha256_blocks_dispatch(state, tail, tail_blocks, use_hw);
    }

    for (int i = 0; i < 8; ++i) {
        store_be32(out32 + i * 4, state[i]);
    }
}

void futureox_sha256_blocks(uint32_t state[8], const uint8_t* data, size_t num_blocks, int allow_hw) {
    if (state == NULL || data == NULL || num_blocks == 0) {
        return;
    }
    sha256_blocks_dispatch(state, data, num_blocks, allow_hw && futureox_sha256_hw_supported());
}

void futureox_sha256_stream_update(
    uint32_t state[8],
    uint8_t block[64],
    size_t* filled,
    uint64_t* length,
    int allow_hw,
    const uint8_t* data,
    size_t data_len
) {
    if (state == NULL || block == NULL || filled == NULL || length == NULL) {
        return;
    }
    if (data_len > 0u && data == NULL) {
        return;
    }
    const int use_hw = allow_hw && futureox_sha256_hw_supported();
    *length += (uint64_t)data_len;
    size_t offset = 0u;
    if (*filled > 0u) {
        const size_t room = 64u - *filled;
        const size_t take = data_len < room ? data_len : room;
        if (take > 0u) {
            memcpy(block + *filled, data, take);
        }
        *filled += take;
        offset += take;
        if (*filled < 64u) {
            return;
        }
        sha256_blocks_dispatch(state, block, 1u, use_hw);
        *filled = 0u;
    }
    const size_t remaining = data_len - offset;
    const size_t whole = remaining - (remaining % 64u);
    if (whole > 0u) {
        sha256_blocks_dispatch(state, data + offset, whole / 64u, use_hw);
        offset += whole;
    }
    const size_t rest = data_len - offset;
    if (rest > 0u) {
        memcpy(block, data + offset, rest);
    }
    *filled = rest;
}

void futureox_sha256_stream_finalize(
    uint32_t state[8],
    const uint8_t block[64],
    size_t filled,
    uint64_t length,
    int allow_hw,
    uint8_t out32[32]
) {
    if (state == NULL || block == NULL || out32 == NULL || filled >= 64u) {
        return;
    }
    uint8_t tail[128];
    memset(tail, 0, sizeof(tail));
    if (filled > 0u) {
        memcpy(tail, block, filled);
    }
    tail[filled] = 0x80u;
    const size_t blocks = filled < 56u ? 1u : 2u;
    const uint64_t bit_len = length * 8u;
    uint8_t* len_dst = tail + blocks * 64u - 8u;
    store_be32(len_dst + 0, (uint32_t)(bit_len >> 32));
    store_be32(len_dst + 4, (uint32_t)(bit_len & 0xFFFFFFFFu));
    sha256_blocks_dispatch(
        state,
        tail,
        blocks,
        allow_hw && futureox_sha256_hw_supported()
    );
    for (int i = 0; i < 8; ++i) {
        store_be32(out32 + i * 4, state[i]);
    }
}

void futureox_sha256_scalar(const uint8_t* data, size_t len, uint8_t out32[32]) {
    if (out32 == NULL) {
        return;
    }
    sha256_compute_impl(data, len, out32, 0, 0);
}

void futureox_sha256_digest(const uint8_t* data, size_t len, uint8_t out32[32]) {
    if (out32 == NULL) {
        return;
    }
    sha256_compute_impl(data, len, out32, 1, 0);
}

void futureox_sha256_legacy_shani(const uint8_t* data, size_t len, uint8_t out32[32]) {
    if (out32 == NULL) {
        return;
    }
    sha256_compute_impl(data, len, out32, 0, 1);
}
