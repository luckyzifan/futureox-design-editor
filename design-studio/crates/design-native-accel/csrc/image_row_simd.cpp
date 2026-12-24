// Byte-exact PNG row expansion kernels. No floating-point operations occur
// here; every conversion copies bytes and fills constant alpha 0xFF lanes.
#include "image_row_simd.hpp"
#include "cpu_features.h"

#include <stddef.h>
#include <stdint.h>
#include <string.h>

#if defined(FUTUREOX_HAVE_AARCH64_ASM) && defined(__aarch64__) && !defined(_MSC_VER)
extern "C" {
size_t futureox_asm_aarch64_expand_rgb8_to_rgba8(
    const uint8_t* src,
    uint8_t* dst,
    size_t pixel_count
);
size_t futureox_asm_aarch64_expand_ga8_to_rgba8(
    const uint8_t* src,
    uint8_t* dst,
    size_t pixel_count
);
size_t futureox_asm_aarch64_expand_gray8_to_rgba8(
    const uint8_t* src,
    uint8_t* dst,
    size_t pixel_count
);
size_t futureox_asm_aarch64_u16be_to_native(
    const uint8_t* src,
    uint16_t* dst,
    size_t sample_count
);
size_t futureox_asm_aarch64_expand_rgba8_to_rgba16be(
    const uint8_t* src,
    uint8_t* dst,
    size_t byte_count
);
}
#endif

#if defined(__aarch64__) || defined(_M_ARM64)
#if defined(_MSC_VER) && !defined(__clang__) && defined(_M_ARM64)
#include <arm64_neon.h>
#else
#include <arm_neon.h>
#endif
#define FUTUREOX_IMAGE_ROW_NEON 1
#elif defined(__x86_64__) || defined(_M_X64) || defined(_M_IX86)
#include <emmintrin.h>
#include <immintrin.h>
#define FUTUREOX_IMAGE_ROW_X86 1
#if !defined(_M_IX86) || (defined(_M_IX86_FP) && _M_IX86_FP >= 2)
#define FUTUREOX_IMAGE_ROW_SSE2 1
#endif
#endif

#if defined(FUTUREOX_HAVE_WIN64_ASM)
extern "C" void futureox_win64_ga8_blocks(const uint8_t* src, uint8_t* dst, size_t blocks);
#endif

namespace {

#if defined(FUTUREOX_IMAGE_ROW_X86)
#if defined(__clang__) || defined(__GNUC__)
#define FUTUREOX_IMAGE_ROW_TARGET_SSSE3 __attribute__((target("ssse3"), noinline))
#else
// Keep extended instructions behind the CPUID gate even with /GL.
#define FUTUREOX_IMAGE_ROW_TARGET_SSSE3 __declspec(noinline)
#endif

// 16 RGB pixels occupy exactly three vectors. Align the four 12-byte
// groups in registers so even a row ending on a page boundary is safe.
FUTUREOX_IMAGE_ROW_TARGET_SSSE3
size_t rgb8_to_rgba8_ssse3(const uint8_t* src, uint8_t* dst, size_t pixels) {
    const __m128i shuffle = _mm_setr_epi8(
        0, 1, 2, -128,
        3, 4, 5, -128,
        6, 7, 8, -128,
        9, 10, 11, -128
    );
    const __m128i alpha = _mm_set1_epi32((int)0xFF000000u);
    size_t i = 0;
    for (; i + 16 <= pixels; i += 16) {
        const auto* p = reinterpret_cast<const __m128i*>(src + i * 3);
        auto* out = reinterpret_cast<__m128i*>(dst + i * 4);
        const __m128i a = _mm_loadu_si128(p);
        const __m128i b = _mm_loadu_si128(p + 1);
        const __m128i c = _mm_loadu_si128(p + 2);
        _mm_storeu_si128(out, _mm_or_si128(_mm_shuffle_epi8(a, shuffle), alpha));
        _mm_storeu_si128(out + 1, _mm_or_si128(_mm_shuffle_epi8(_mm_alignr_epi8(b, a, 12), shuffle), alpha));
        _mm_storeu_si128(out + 2, _mm_or_si128(_mm_shuffle_epi8(_mm_alignr_epi8(c, b, 8), shuffle), alpha));
        _mm_storeu_si128(out + 3, _mm_or_si128(_mm_shuffle_epi8(_mm_srli_si128(c, 4), shuffle), alpha));
    }
    // A 16-byte load for four pixels needs at least six remaining.
    while (i + 6 <= pixels) {
        const __m128i input = _mm_loadu_si128((const __m128i*)(src + i * 3));
        const __m128i expanded = _mm_shuffle_epi8(input, shuffle);
        _mm_storeu_si128((__m128i*)(dst + i * 4), _mm_or_si128(expanded, alpha));
        i += 4;
    }
    return i;
}

// 4 grayscale-alpha pixels (8 bytes) -> 4 RGBA pixels (16 bytes). The low
// 64-bit load matches the 8-byte input span exactly.
FUTUREOX_IMAGE_ROW_TARGET_SSSE3
size_t ga8_to_rgba8_ssse3(const uint8_t* src, uint8_t* dst, size_t pixels) {
    const __m128i shuffle = _mm_setr_epi8(
        0, 0, 0, 1,
        2, 2, 2, 3,
        4, 4, 4, 5,
        6, 6, 6, 7
    );
    size_t i = 0;
    while (i + 4 <= pixels) {
        const __m128i input = _mm_loadl_epi64((const __m128i*)(src + i * 2));
        _mm_storeu_si128((__m128i*)(dst + i * 4), _mm_shuffle_epi8(input, shuffle));
        i += 4;
    }
    return i;
}
#endif

inline void rgb8_to_rgba8_scalar(
    const uint8_t* src,
    uint8_t* dst,
    size_t begin,
    size_t pixels
) {
    for (size_t i = begin; i < pixels; ++i) {
        const uint8_t* p = src + i * 3;
        uint8_t* out = dst + i * 4;
        out[0] = p[0];
        out[1] = p[1];
        out[2] = p[2];
        out[3] = 0xFFu;
    }
}

inline void ga8_to_rgba8_scalar(
    const uint8_t* src,
    uint8_t* dst,
    size_t begin,
    size_t pixels
) {
    for (size_t i = begin; i < pixels; ++i) {
        const uint8_t* p = src + i * 2;
        uint8_t* out = dst + i * 4;
        out[0] = p[0];
        out[1] = p[0];
        out[2] = p[0];
        out[3] = p[1];
    }
}

inline void gray8_to_rgba8_scalar(
    const uint8_t* src,
    uint8_t* dst,
    size_t begin,
    size_t pixels
) {
    for (size_t i = begin; i < pixels; ++i) {
        const uint8_t g = src[i];
        uint8_t* out = dst + i * 4;
        out[0] = g;
        out[1] = g;
        out[2] = g;
        out[3] = 0xFFu;
    }
}

} // namespace

extern "C" void futureox_cpp_simd_rgb8_to_rgba8(
    const uint8_t* src,
    uint8_t* dst,
    size_t pixel_count
) {
    if (pixel_count == 0u) {
        return;
    }
    size_t done = 0u;
#if defined(FUTUREOX_HAVE_AARCH64_ASM) && defined(__aarch64__) && !defined(_MSC_VER)
    done = futureox_asm_aarch64_expand_rgb8_to_rgba8(src, dst, pixel_count);
#elif defined(FUTUREOX_IMAGE_ROW_NEON)
    const uint8x16_t alpha = vdupq_n_u8(0xFFu);
    while (done + 16u <= pixel_count) {
        const uint8x16x3_t input = vld3q_u8(src + done * 3u);
        const uint8x16x4_t out = { { input.val[0], input.val[1], input.val[2], alpha } };
        vst4q_u8(dst + done * 4u, out);
        done += 16u;
    }
#elif defined(FUTUREOX_IMAGE_ROW_X86)
    if (pixel_count >= 6 && (futureox_cpu_features() & FUTUREOX_CPU_X86_SSSE3) != 0u) {
        done = rgb8_to_rgba8_ssse3(src, dst, pixel_count);
    }
#endif
    rgb8_to_rgba8_scalar(src, dst, done, pixel_count);
}

extern "C" void futureox_cpp_simd_ga8_to_rgba8(
    const uint8_t* src,
    uint8_t* dst,
    size_t pixel_count
) {
    if (pixel_count == 0u) {
        return;
    }
    size_t done = 0u;
#if defined(FUTUREOX_HAVE_AARCH64_ASM) && defined(__aarch64__) && !defined(_MSC_VER)
    done = futureox_asm_aarch64_expand_ga8_to_rgba8(src, dst, pixel_count);
#elif defined(FUTUREOX_IMAGE_ROW_NEON)
    while (done + 16u <= pixel_count) {
        const uint8x16x2_t input = vld2q_u8(src + done * 2u);
        const uint8x16x4_t out = { { input.val[0], input.val[0], input.val[0], input.val[1] } };
        vst4q_u8(dst + done * 4u, out);
        done += 16u;
    }
#elif defined(FUTUREOX_IMAGE_ROW_X86)
    if (pixel_count >= 4) {
        const uint64_t features = futureox_cpu_features();
#if defined(FUTUREOX_HAVE_WIN64_ASM)
        if (pixel_count >= 16 && (features & FUTUREOX_CPU_X86_AVX2)) {
            futureox_win64_ga8_blocks(src, dst, pixel_count / 16);
            done = pixel_count / 16 * 16;
        }
#endif
        if (pixel_count - done >= 4 && (features & FUTUREOX_CPU_X86_SSSE3)) {
            done += ga8_to_rgba8_ssse3(src + done * 2, dst + done * 4, pixel_count - done);
        }
    }
#endif
    ga8_to_rgba8_scalar(src, dst, done, pixel_count);
}

extern "C" void futureox_cpp_simd_gray8_to_rgba8(
    const uint8_t* src,
    uint8_t* dst,
    size_t pixel_count
) {
    if (pixel_count == 0u) {
        return;
    }
    size_t done = 0u;
#if defined(FUTUREOX_HAVE_AARCH64_ASM) && defined(__aarch64__) && !defined(_MSC_VER)
    done = futureox_asm_aarch64_expand_gray8_to_rgba8(src, dst, pixel_count);
#elif defined(FUTUREOX_IMAGE_ROW_NEON)
    const uint8x16_t alpha = vdupq_n_u8(0xFFu);
    while (done + 16u <= pixel_count) {
        const uint8x16_t gray = vld1q_u8(src + done);
        const uint8x16x4_t out = { { gray, gray, gray, alpha } };
        vst4q_u8(dst + done * 4u, out);
        done += 16u;
    }
#elif defined(FUTUREOX_IMAGE_ROW_SSE2)
    const __m128i alpha = _mm_set1_epi32((int)0xFF000000u);
    while (done + 8u <= pixel_count) {
        const __m128i input = _mm_loadl_epi64((const __m128i*)(src + done));
        const __m128i dup = _mm_unpacklo_epi8(input, input);
        _mm_storeu_si128((__m128i*)(dst + done * 4u), _mm_or_si128(_mm_unpacklo_epi16(dup, dup), alpha));
        _mm_storeu_si128((__m128i*)(dst + done * 4u + 16u), _mm_or_si128(_mm_unpackhi_epi16(dup, dup), alpha));
        done += 8u;
    }
#endif
    gray8_to_rgba8_scalar(src, dst, done, pixel_count);
}

extern "C" void futureox_cpp_simd_u16be_to_native(
    const uint8_t* src,
    uint16_t* dst,
    size_t sample_count
) {
    if (sample_count == 0u) {
        return;
    }
    size_t done = 0u;
#if defined(__BYTE_ORDER__) && __BYTE_ORDER__ == __ORDER_BIG_ENDIAN__
    memcpy(dst, src, sample_count * sizeof(uint16_t));
    return;
#else
#if defined(FUTUREOX_HAVE_AARCH64_ASM) && defined(__aarch64__) && !defined(_MSC_VER)
    done = futureox_asm_aarch64_u16be_to_native(src, dst, sample_count);
#elif defined(FUTUREOX_IMAGE_ROW_NEON)
    while (done + 8u <= sample_count) {
        const uint8x16_t input = vld1q_u8(src + done * 2u);
        vst1q_u8(reinterpret_cast<uint8_t*>(dst + done), vrev16q_u8(input));
        done += 8u;
    }
#elif defined(FUTUREOX_IMAGE_ROW_SSE2)
    while (done + 8u <= sample_count) {
        const __m128i input = _mm_loadu_si128(
            reinterpret_cast<const __m128i*>(src + done * 2u)
        );
        const __m128i swapped = _mm_or_si128(
            _mm_slli_epi16(input, 8),
            _mm_srli_epi16(input, 8)
        );
        _mm_storeu_si128(reinterpret_cast<__m128i*>(dst + done), swapped);
        done += 8u;
    }
#endif
    for (size_t i = done; i < sample_count; ++i) {
        const uint8_t hi = src[i * 2u];
        const uint8_t lo = src[i * 2u + 1u];
        dst[i] = static_cast<uint16_t>((static_cast<uint16_t>(hi) << 8) | lo);
    }
#endif
}

extern "C" void futureox_cpp_simd_rgba8_to_rgba16be(
    const uint8_t* src,
    uint8_t* dst,
    size_t byte_count
) {
    if (byte_count == 0u) {
        return;
    }
    size_t done = 0u;
#if defined(FUTUREOX_HAVE_AARCH64_ASM) && defined(__aarch64__) && !defined(_MSC_VER)
    done = futureox_asm_aarch64_expand_rgba8_to_rgba16be(src, dst, byte_count);
#elif defined(FUTUREOX_IMAGE_ROW_NEON)
    while (done + 16u <= byte_count) {
        const uint8x16_t input = vld1q_u8(src + done);
        const uint8x16_t lo = vzip1q_u8(input, input);
        const uint8x16_t hi = vzip2q_u8(input, input);
        vst1q_u8(dst + done * 2u, lo);
        vst1q_u8(dst + done * 2u + 16u, hi);
        done += 16u;
    }
#elif defined(FUTUREOX_IMAGE_ROW_SSE2)
    while (done + 16u <= byte_count) {
        const __m128i input = _mm_loadu_si128(reinterpret_cast<const __m128i*>(src + done));
        _mm_storeu_si128(
            reinterpret_cast<__m128i*>(dst + done * 2u),
            _mm_unpacklo_epi8(input, input)
        );
        _mm_storeu_si128(
            reinterpret_cast<__m128i*>(dst + done * 2u + 16u),
            _mm_unpackhi_epi8(input, input)
        );
        done += 16u;
    }
#endif
    for (size_t i = done; i < byte_count; ++i) {
        dst[i * 2u] = src[i];
        dst[i * 2u + 1u] = src[i];
    }
}
