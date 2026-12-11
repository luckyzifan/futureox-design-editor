// Premultiplied f32 RGBA to straight RGBA8. Keep binary32 division (never
// reciprocal multiplication) and clear all four channels for sub-byte alpha.
#include <stdint.h>
#include <stddef.h>

#if defined(__aarch64__) || defined(_M_ARM64)
#include <arm_neon.h>
static inline uint32x4_t quantize(float32x4_t v) {
    // Propagate NaNs through both operations. FMAXNM/FMINNM would turn a
    // signalling NaN into 1 after the second clamp instead of encoding zero.
    v = vmaxq_f32(v, vdupq_n_f32(0.f));
    v = vminq_f32(v, vdupq_n_f32(1.f));
    return vcvtaq_u32_f32(vmulq_n_f32(v, 255.f));
}
#elif defined(__x86_64__) || defined(_M_X64)
#include <emmintrin.h>
static inline __m128i quantize(__m128 v) {
    // SSE max chooses operand two for unordered inputs.
    v = _mm_min_ps(_mm_max_ps(v, _mm_setzero_ps()), _mm_set1_ps(1.f));
    const __m128 scaled = _mm_mul_ps(v, _mm_set1_ps(255.f));
    const __m128 half = _mm_set1_ps(.5f);
    return _mm_cvttps_epi32(_mm_and_ps(_mm_cmpge_ps(scaled, half), _mm_add_ps(scaled, half)));
}
#endif

size_t futureox_rgba8_blocks(const float *p, uint8_t *out, size_t count) {
#if defined(__aarch64__) || defined(_M_ARM64)
    const float32x4_t one = vdupq_n_f32(1.f);
    for (size_t i = 0; i < count; i += 4, p += 16, out += 16) {
        float32x4x4_t c = vld4q_f32(p);
        const uint32x4_t alpha = quantize(c.val[3]);
        const uint32x4_t clear = vceqzq_u32(alpha);
        if (!vminvq_u32(vceqq_f32(c.val[3], one))) {
            const float32x4_t a = vbslq_f32(clear, one, c.val[3]);
            for (int k = 0; k < 3; k++) c.val[k] = vdivq_f32(c.val[k], a);
        }
        uint32x4_t word = vorrq_u32(quantize(c.val[0]), vshlq_n_u32(quantize(c.val[1]), 8));
        word = vorrq_u32(word, vshlq_n_u32(quantize(c.val[2]), 16));
        word = vorrq_u32(word, vshlq_n_u32(alpha, 24));
        vst1q_u8(out, vreinterpretq_u8_u32(vbicq_u32(word, clear)));
    }
    return count;
#elif defined(__x86_64__) || defined(_M_X64)
    const __m128 one = _mm_set1_ps(1.f);
    for (size_t i = 0; i < count; i += 4, p += 16, out += 16) {
        __m128 r = _mm_loadu_ps(p), g = _mm_loadu_ps(p + 4);
        __m128 b = _mm_loadu_ps(p + 8), a = _mm_loadu_ps(p + 12);
        _MM_TRANSPOSE4_PS(r, g, b, a);
        const __m128i alpha = quantize(a);
        const __m128i clear = _mm_cmpeq_epi32(alpha, _mm_setzero_si128());
        if (_mm_movemask_ps(_mm_cmpeq_ps(a, one)) != 15) {
            const __m128 mask = _mm_castsi128_ps(clear);
            a = _mm_or_ps(_mm_and_ps(mask, one), _mm_andnot_ps(mask, a));
            r = _mm_div_ps(r, a);
            g = _mm_div_ps(g, a);
            b = _mm_div_ps(b, a);
        }
        __m128i word = _mm_or_si128(quantize(r), _mm_slli_epi32(quantize(g), 8));
        word = _mm_or_si128(word, _mm_slli_epi32(quantize(b), 16));
        word = _mm_or_si128(word, _mm_slli_epi32(alpha, 24));
        _mm_storeu_si128((__m128i *)out, _mm_andnot_si128(clear, word));
    }
    return count;
#else
    (void)p; (void)out; (void)count;
    return 0;
#endif
}
