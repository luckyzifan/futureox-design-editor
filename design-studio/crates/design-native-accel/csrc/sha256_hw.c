#include "sha256_hw.h"
#include <string.h>

#if defined(__aarch64__) || defined(_M_ARM64)
#include <arm_neon.h>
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

static void sha256_blocks_scalar(uint32_t state[8], const uint8_t* data, size_t num_blocks) {
    for (size_t b = 0; b < num_blocks; ++b) {
        const uint8_t* blk = data + b * 64;
        uint32_t w[64];
        for (int i = 0; i < 16; ++i) {
            w[i] = load_be32(blk + i * 4);
        }
        for (int i = 16; i < 64; ++i) {
            const uint32_t s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >> 3);
            const uint32_t s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16] + s0 + w[i - 7] + s1;
        }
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
}

#if defined(FUTUREOX_SHA256_ARM64) && (defined(__GNUC__) || defined(__clang__))
#if defined(__clang__)
__attribute__((target("crypto")))
#else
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
    static int cached = -1;
    int state = __atomic_load_n(&cached, __ATOMIC_RELAXED);
    if (state >= 0) {
        return state;
    }
    int supported = 0;
#if defined(FUTUREOX_SHA256_ARM64) && (defined(__GNUC__) || defined(__clang__))
#if defined(__APPLE__)
    int val = 0;
    size_t sz = sizeof(val);
    if (sysctlbyname("hw.optional.arm.FEAT_SHA256", &val, &sz, NULL, 0) == 0 && val != 0) {
        supported = 1;
    } else {
        // Every Apple Silicon macOS chip implements ARMv8 SHA-256.
        supported = 1;
    }
#elif defined(__linux__)
    supported = (getauxval(AT_HWCAP) & HWCAP_SHA2) != 0 ? 1 : 0;
#elif defined(_WIN32)
    supported = IsProcessorFeaturePresent(PF_ARM_V8_CRYPTO_INSTRUCTIONS_AVAILABLE) ? 1 : 0;
#endif
#elif defined(FUTUREOX_SHA256_X86_64)
#if defined(__GNUC__) || defined(__clang__)
    unsigned int eax = 0, ebx = 0, ecx = 0, edx = 0;
    if (__get_cpuid(1, &eax, &ebx, &ecx, &edx)) {
        const int ssse3 = (ecx & (1u << 9)) != 0u;
        const int sse41 = (ecx & (1u << 19)) != 0u;
        if (ssse3 && sse41) {
            unsigned int eax7 = 0, ebx7 = 0, ecx7 = 0, edx7 = 0;
            if (__get_cpuid_count(7, 0, &eax7, &ebx7, &ecx7, &edx7)) {
                supported = (ebx7 & (1u << 29)) != 0u ? 1 : 0;
            }
        }
    }
#elif defined(_MSC_VER)
    int info[4] = {0, 0, 0, 0};
    __cpuid(info, 0);
    if (info[0] >= 7) {
        __cpuid(info, 1);
        const int ssse3 = (info[2] & (1 << 9)) != 0;
        const int sse41 = (info[2] & (1 << 19)) != 0;
        if (ssse3 && sse41) {
            int info7[4] = {0, 0, 0, 0};
            __cpuidex(info7, 7, 0);
            supported = (info7[1] & (1 << 29)) != 0 ? 1 : 0;
        }
    }
#endif
#endif
    __atomic_store_n(&cached, supported, __ATOMIC_RELAXED);
    return supported;
}

// Single block dispatch shared by the one-shot digest and the streaming state
// API: hardware rounds when allowed and detected, otherwise the C11 scalar path.
static void sha256_blocks_dispatch(
    uint32_t state[8],
    const uint8_t* data,
    size_t num_blocks,
    int use_hw
) {
#if defined(FUTUREOX_SHA256_ARM64) && (defined(__GNUC__) || defined(__clang__))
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
    int allow_hw
) {
    uint32_t state[8] = {
        0x6a09e667u, 0xbb67ae85u, 0x3c6ef372u, 0xa54ff53au,
        0x510e527fu, 0x9b05688cu, 0x1f83d9abu, 0x5be0cd19u
    };

    const int use_hw = allow_hw && futureox_sha256_hw_supported();
    const size_t full_blocks = len / 64;
    if (full_blocks > 0 && data != NULL) {
        sha256_blocks_dispatch(state, data, full_blocks, use_hw);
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

    sha256_blocks_dispatch(state, tail, tail_blocks, use_hw);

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

void futureox_sha256_scalar(const uint8_t* data, size_t len, uint8_t out32[32]) {
    if (out32 == NULL) {
        return;
    }
    sha256_compute_impl(data, len, out32, 0);
}

void futureox_sha256_digest(const uint8_t* data, size_t len, uint8_t out32[32]) {
    if (out32 == NULL) {
        return;
    }
    sha256_compute_impl(data, len, out32, 1);
}
