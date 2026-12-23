// ASan/UBSan native smoke harness for the C11/C++17 kernels and platform
// bridges. Compiled and run by `scripts/check-native-memory-safety.mjs`.
// Exercises every native boundary with heap allocations, block tails, invalid
// inputs and repeated create/lookup/destroy ownership cycles so sanitizer runs
// cover more than happy-path unit tests.

#include "android_font_ndk.h"
#include "box_blur_simd.hpp"
#include "bilinear_tint_simd.hpp"
#include "cpu_features.h"
#include "gpu_buffer_simd.hpp"
#include "figma_gradient_simd.hpp"
#include "image_mipmap_simd.hpp"
#include "image_row_simd.hpp"
#include "pixel_simd.hpp"
#include "platform_shm.h"
#include "scanline_simd.hpp"
#include "png_filter_simd.h"
#include "sha1_hw.h"
#include "sha256_hw.h"
#include "spatial_simd.hpp"
#include "vector_color_simd.hpp"
#include "surface_ops_simd.h"

#if defined(__APPLE__)
#include "apple_iosurface.h"
#endif

#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <limits>
#include <vector>

extern "C" {
size_t futureox_simd_json_plain_ascii_prefix(const uint8_t* buf, size_t len);
size_t futureox_simd_json_whitespace_prefix(const uint8_t* buf, size_t len);
int64_t futureox_simd_base64_decoded_len(const uint8_t* buf, size_t len);
int64_t futureox_simd_base64_decode(
    const uint8_t* src,
    size_t src_len,
    uint8_t* dst,
    size_t dst_cap
);
size_t futureox_simd_base64_encode(const uint8_t* src, size_t src_len, uint8_t* dst);
int32_t futureox_simd_rgba8_is_fully_opaque(const uint8_t* rgba, size_t byte_len);
}

static int failures = 0;
#define CHECK(cond)                                                              \
    do {                                                                         \
        if (!(cond)) {                                                           \
            std::fprintf(stderr, "CHECK failed at line %d: %s\n", __LINE__, #cond); \
            ++failures;                                                          \
        }                                                                        \
    } while (0)

static void exercise_cpu_feature_detector() {
    const uint64_t features = futureox_cpu_features();
    CHECK((features & FUTUREOX_CPU_READY) != 0u);
    CHECK(features == futureox_cpu_features());
    const char* arch = futureox_cpu_architecture();
    CHECK(arch != nullptr);
#if defined(__x86_64__) || defined(_M_X64)
    CHECK(std::strcmp(arch, "x86_64") == 0);
    CHECK((features & FUTUREOX_CPU_X86_SSE2) != 0u);
    if ((features & FUTUREOX_CPU_X86_AVX2) != 0u) {
        CHECK((features & FUTUREOX_CPU_X86_AVX) != 0u);
        CHECK((features & FUTUREOX_CPU_X86_SSSE3) != 0u);
        CHECK((features & FUTUREOX_CPU_X86_SSE41) != 0u);
    }
    if ((features & (FUTUREOX_CPU_X86_FMA | FUTUREOX_CPU_X86_F16C)) != 0u) {
        CHECK((features & FUTUREOX_CPU_X86_AVX) != 0u);
    }
    if ((features & (FUTUREOX_CPU_X86_VAES | FUTUREOX_CPU_X86_VPCLMULQDQ)) != 0u) {
        CHECK((features & FUTUREOX_CPU_X86_AVX) != 0u);
    }
    if ((features & FUTUREOX_CPU_X86_AVX512F) != 0u) {
        CHECK((features & FUTUREOX_CPU_X86_AVX) != 0u);
        CHECK((features & FUTUREOX_CPU_X86_AVX2) != 0u);
    }
    const uint64_t avx512_extensions =
        FUTUREOX_CPU_X86_AVX512DQ | FUTUREOX_CPU_X86_AVX512CD |
        FUTUREOX_CPU_X86_AVX512VNNI | FUTUREOX_CPU_X86_AVX512VPOPCNTDQ |
        FUTUREOX_CPU_X86_AVX512VBMI | FUTUREOX_CPU_X86_AVX512VBMI2 |
        FUTUREOX_CPU_X86_AVX512BITALG | FUTUREOX_CPU_X86_AVX512IFMA |
        FUTUREOX_CPU_X86_AVX512VP2INTERSECT | FUTUREOX_CPU_X86_AVX512BF16 |
        FUTUREOX_CPU_X86_AVX512FP16;
    if ((features & avx512_extensions) != 0u) {
        CHECK((features & FUTUREOX_CPU_X86_AVX512F) != 0u);
        CHECK((features & FUTUREOX_CPU_X86_AVX) != 0u);
    }
#elif defined(__aarch64__) || defined(_M_ARM64)
    CHECK(std::strcmp(arch, "arm64") == 0);
    CHECK((features & FUTUREOX_CPU_ARM_NEON) != 0u);
    if ((features & FUTUREOX_CPU_ARM_SVE2) != 0u) {
        CHECK((features & FUTUREOX_CPU_ARM_SVE) != 0u);
    }
#else
    CHECK(std::strcmp(arch, "generic") == 0);
#endif
}

static void exercise_host_topology() {
    // Synthetic capacity/core arrays: only distinct (package, core) pairs at
    // the highest positive capacity are counted; SMT duplicates collapse and
    // lower-capacity cores are ignored.
    const int32_t capacities[] = {1024, 1024, 1024, 512, 512, 1024};
    const int32_t packages[] = {0, 0, 1, 0, 0, 0};
    const int32_t cores[] = {0, 0, 0, 1, 2, 1};
    CHECK(futureox_count_unique_highest_capacity_cores(
              capacities, packages, cores, 6) == 3u);
    CHECK(futureox_count_unique_highest_capacity_cores(
              capacities, nullptr, cores, 6) == 2u);
    CHECK(futureox_count_unique_highest_capacity_cores(
              capacities, packages, cores, 0) == 0u);
    CHECK(futureox_count_unique_highest_capacity_cores(
              nullptr, packages, cores, 6) == 0u);
    CHECK(futureox_count_unique_highest_capacity_cores(
              capacities, packages, nullptr, 6) == 0u);

    const int32_t homogeneous_caps[] = {512, 512, 512, 512};
    const int32_t homogeneous_cores[] = {0, 0, 1, 2};
    CHECK(futureox_count_unique_highest_capacity_cores(
              homogeneous_caps, nullptr, homogeneous_cores, 4) == 3u);

    const int32_t zero_caps[] = {0, -1};
    const int32_t zero_cores[] = {0, 1};
    CHECK(futureox_count_unique_highest_capacity_cores(
              zero_caps, nullptr, zero_cores, 2) == 0u);

    CHECK(futureox_host_perf_core_count() > 0u);
}

static void exercise_pixel_and_buffer_kernels() {
    const size_t pixels = 4099; // deliberately non-multiple-of-4/8/16 tail
    std::vector<uint8_t> rgba(pixels * 4);
    for (size_t i = 0; i < rgba.size(); ++i) {
        rgba[i] = static_cast<uint8_t>(i * 73u + 19u);
    }
    std::vector<float> f32(pixels * 4, 0.0f);
    futureox_cpp_simd_rgba8_to_premul_f32(rgba.data(), f32.data(), pixels);
    CHECK(f32[0] == static_cast<float>(rgba[0]) / 255.0f *
                        (static_cast<float>(rgba[3]) / 255.0f));
    CHECK(f32[3] == static_cast<float>(rgba[3]) / 255.0f);
    CHECK(f32[(pixels - 1) * 4 + 3] ==
          static_cast<float>(rgba[(pixels - 1) * 4 + 3]) / 255.0f);

    // Opaque, transparent and special float alpha regimes.
    std::vector<float> special(pixels * 4, 0.0f);
    for (size_t i = 0; i < pixels; ++i) {
        const float a = (i % 5 == 0) ? 0.0f
                        : (i % 5 == 1) ? 1.0f
                        : (i % 5 == 2) ? std::numeric_limits<float>::quiet_NaN()
                        : (i % 5 == 3) ? std::numeric_limits<float>::infinity()
                                       : 0.375f;
        special[i * 4 + 0] = 0.5f * a;
        special[i * 4 + 1] = -0.0f;
        special[i * 4 + 2] = std::numeric_limits<float>::quiet_NaN();
        special[i * 4 + 3] = a;
    }
    std::vector<uint8_t> straight(pixels * 4, 0xAA);
    futureox_cpp_simd_premul_f32_to_rgba8(special.data(), straight.data(), pixels);
    CHECK(straight[3] == 0u); // alpha NaN quantizes to zero

    std::vector<float> composite(pixels * 4, 0.25f);
    std::vector<float> masks(pixels, 0.5f);
    futureox_cpp_simd_composite_over_normal_f32x4(composite.data(), f32.data(), pixels);
    futureox_cpp_simd_composite_over_normal_opacity_f32x4(
        composite.data(), f32.data(), pixels, 0.75f);
    futureox_cpp_simd_composite_over_normal_masked_f32x4(
        composite.data(), f32.data(), masks.data(), pixels, 0.5f);
    futureox_cpp_simd_scale_f32x4(composite.data(), pixels, 0.5f);
    const float matrix[9] = {
        0.822462f, 0.177538f, 0.0f,
        0.033194f, 0.966806f, 0.0f,
        0.017083f, 0.072397f, 0.910520f,
    };
    futureox_cpp_simd_color_matrix_3x3_f32x4(composite.data(), pixels, matrix);
    futureox_cpp_simd_quantize_rgba8_f32x4(composite.data(), pixels);
    CHECK(std::isfinite(composite[0]) || std::isnan(composite[0]));

    // Dirty-span diff and exact unorm conversion.
    std::vector<uint8_t> old_buf(8193, 0x5A), new_buf(8193, 0x5A);
    new_buf[4097] ^= 0x80u;
    size_t start = 0, end = 0;
    CHECK(futureox_simd_diff_span_4b(
              old_buf.data(), old_buf.size(), new_buf.data(), new_buf.size(), &start, &end) == 1);
    CHECK(start <= 4097 && end > 4097);
    std::vector<float> unorm(pixels);
    futureox_simd_unorm8_to_f32(rgba.data(), unorm.data(), pixels);
    CHECK(unorm[255] == static_cast<float>(rgba[255]) / 255.0f);
    CHECK(futureox_simd_diff_span_4b(nullptr, 0, new_buf.data(), new_buf.size(), &start, &end) == 1);

    // Exact tight-surface mipmap reductions (byte and linear domains).
    std::vector<float> mip_src(9u * 7u * 4u);
    for (size_t i = 0; i < mip_src.size(); ++i) {
        mip_src[i] = (i % 29u) == 0u ? 0.0f : (static_cast<float>((i * 17u) % 255u) / 255.0f);
    }
    std::vector<float> mip_byte(5u * 4u * 4u, 0.0f), mip_linear(5u * 4u * 4u, 0.0f);
    CHECK(futureox_cpp_simd_mipmap_byte_tight(mip_src.data(), 9u, 7u, mip_byte.data()) == 1);
    CHECK(futureox_cpp_simd_mipmap_linear_tight(mip_src.data(), 9u, 7u, mip_linear.data()) == 1);
    CHECK(std::isfinite(mip_byte[0]) && std::isfinite(mip_linear[0]));
    CHECK(futureox_cpp_simd_mipmap_byte_tight(nullptr, 9u, 7u, mip_byte.data()) == 0);
    CHECK(futureox_cpp_simd_mipmap_linear_tight(mip_src.data(), 0u, 7u, mip_linear.data()) == 0);

    // Strided row packing.
    const size_t rows = 37, row_bytes = 37, stride = 64;
    std::vector<uint8_t> padded(rows * stride, 0xCC), packed(rows * row_bytes, 0);
    futureox_simd_pack_strided_rows(padded.data(), stride, row_bytes, rows, packed.data());
    CHECK(packed[0] == padded[0]);
    CHECK(packed[(rows - 1) * row_bytes + row_bytes - 1] ==
          padded[(rows - 1) * stride + row_bytes - 1]);
}

static void exercise_scanners_and_sha() {
    // JSON plain ASCII prefix stops at quote/backslash/control/non-ASCII.
    std::vector<uint8_t> json(257, 'a');
    json[129] = '"';
    CHECK(futureox_simd_json_plain_ascii_prefix(json.data(), json.size()) == 129);
    std::vector<uint8_t> whitespace(131, ' ');
    whitespace[65] = '\n';
    whitespace[66] = 'x';
    CHECK(futureox_simd_json_whitespace_prefix(whitespace.data(), whitespace.size()) == 66);

    // Base64 encode/decode roundtrip across block and tail lengths; invalid input fails closed.
    for (size_t len : {0u, 1u, 2u, 3u, 11u, 12u, 23u, 24u, 47u, 48u, 49u, 255u, 1024u, 4099u}) {
        std::vector<uint8_t> raw(len);
        for (size_t i = 0; i < len; ++i) raw[i] = static_cast<uint8_t>(i * 37u + 11u);
        const size_t encoded_cap = ((len + 2u) / 3u) * 4u;
        std::vector<uint8_t> encoded(encoded_cap + 4, 0xEE);
        const size_t written = futureox_simd_base64_encode(raw.data(), raw.size(), encoded.data());
        CHECK(written == encoded_cap);
        if (len > 0) {
            CHECK(encoded[written - 1] == '=' || written % 4 == 0);
        }
        if (len > 0) {
            const int64_t decoded_len = futureox_simd_base64_decoded_len(encoded.data(), written);
            CHECK(decoded_len >= 0);
            std::vector<uint8_t> decoded(static_cast<size_t>(decoded_len) + 4, 0xDD);
            const int64_t got = futureox_simd_base64_decode(
                encoded.data(), written, decoded.data(), static_cast<size_t>(decoded_len));
            CHECK(got == static_cast<int64_t>(len));
            CHECK(std::memcmp(decoded.data(), raw.data(), len) == 0);
            if (decoded_len > 0) {
                CHECK(futureox_simd_base64_decode(
                          encoded.data(), written, decoded.data(),
                          static_cast<size_t>(decoded_len) - 1) < 0);
            }
        }
    }
    const uint8_t invalid_b64[4] = {'!', '!', '!', '!'};
    CHECK(futureox_simd_base64_decoded_len(invalid_b64, 4) < 0);
    uint8_t tiny_out[8];
    CHECK(futureox_simd_base64_decode(invalid_b64, 4, tiny_out, sizeof(tiny_out)) < 0);

    // RGBA opaque scan.
    std::vector<uint8_t> opaque(4096, 0xFF);
    for (size_t i = 0; i < opaque.size(); i += 4) opaque[i] = static_cast<uint8_t>(i);
    CHECK(futureox_simd_rgba8_is_fully_opaque(opaque.data(), opaque.size()) == 1);
    opaque[opaque.size() - 1] = 0xFE;
    CHECK(futureox_simd_rgba8_is_fully_opaque(opaque.data(), opaque.size()) == 0);
    CHECK(futureox_simd_rgba8_is_fully_opaque(opaque.data(), opaque.size() - 1) == 0);

    // SHA-256 hardware vs portable C11 parity and NIST "abc" vector.
    const uint8_t abc[3] = {'a', 'b', 'c'};
    static const uint8_t abc_digest[32] = {
        0xba, 0x78, 0x16, 0xbf, 0x8f, 0x01, 0xcf, 0xea,
        0x41, 0x41, 0x40, 0xde, 0x5d, 0xae, 0x22, 0x23,
        0xb0, 0x03, 0x61, 0xa3, 0x96, 0x17, 0x7a, 0x9c,
        0xb4, 0x10, 0xff, 0x61, 0xf2, 0x00, 0x15, 0xad,
    };
    uint8_t hw_digest[32], scalar_digest[32];
    futureox_sha256_digest(abc, sizeof(abc), hw_digest);
    futureox_sha256_scalar(abc, sizeof(abc), scalar_digest);
    CHECK(std::memcmp(hw_digest, abc_digest, 32) == 0);
    CHECK(std::memcmp(hw_digest, scalar_digest, 32) == 0);
    for (size_t len : {0u, 1u, 55u, 56u, 63u, 64u, 65u, 129u, 257u, 4099u}) {
        std::vector<uint8_t> msg(len);
        for (size_t i = 0; i < len; ++i) msg[i] = static_cast<uint8_t>(i * 19u + 5u);
        futureox_sha256_digest(msg.empty() ? nullptr : msg.data(), len, hw_digest);
        futureox_sha256_scalar(msg.empty() ? nullptr : msg.data(), len, scalar_digest);
        CHECK(std::memcmp(hw_digest, scalar_digest, 32) == 0);
    }
    uint32_t state[8] = {
        0x6a09e667u, 0xbb67ae85u, 0x3c6ef372u, 0xa54ff53au,
        0x510e527fu, 0x9b05688cu, 0x1f83d9abu, 0x5be0cd19u,
    };
    uint8_t block[64] = {0};
    futureox_sha256_blocks(state, block, 1, 1);
    futureox_sha256_blocks(state, block, 1, 0);
    CHECK(state[0] != 0u);

    // SHA-1 hardware vs portable C11 parity, NIST vectors and NULL/zero safety.
    static const uint8_t sha1_abc[20] = {
        0xa9, 0x99, 0x3e, 0x36, 0x47, 0x06, 0x81, 0x6a,
        0xba, 0x3e, 0x25, 0x71, 0x78, 0x50, 0xc2, 0x6c,
        0x9c, 0xd0, 0xd8, 0x9d,
    };
    static const uint8_t sha1_empty[20] = {
        0xda, 0x39, 0xa3, 0xee, 0x5e, 0x6b, 0x4b, 0x0d,
        0x32, 0x55, 0xbf, 0xef, 0x95, 0x60, 0x18, 0x90,
        0xaf, 0xd8, 0x07, 0x09,
    };
    uint8_t sha1_hw[20], sha1_scalar[20];
    futureox_sha1_digest(abc, sizeof(abc), sha1_hw);
    futureox_sha1_scalar(abc, sizeof(abc), sha1_scalar);
    CHECK(std::memcmp(sha1_hw, sha1_abc, 20) == 0);
    CHECK(std::memcmp(sha1_hw, sha1_scalar, 20) == 0);
    futureox_sha1_digest(nullptr, 0, sha1_hw);
    futureox_sha1_scalar(nullptr, 0, sha1_scalar);
    CHECK(std::memcmp(sha1_hw, sha1_empty, 20) == 0);
    CHECK(std::memcmp(sha1_hw, sha1_scalar, 20) == 0);
    futureox_sha1_digest(abc, sizeof(abc), nullptr);
    futureox_sha1_scalar(abc, sizeof(abc), nullptr);
    for (size_t len : {0u, 1u, 3u, 55u, 56u, 63u, 64u, 65u, 127u, 128u, 129u, 257u, 4099u}) {
        std::vector<uint8_t> msg(len);
        for (size_t i = 0; i < len; ++i) msg[i] = static_cast<uint8_t>(i * 37u + 11u);
        futureox_sha1_digest(msg.empty() ? nullptr : msg.data(), len, sha1_hw);
        futureox_sha1_scalar(msg.empty() ? nullptr : msg.data(), len, sha1_scalar);
        CHECK(std::memcmp(sha1_hw, sha1_scalar, 20) == 0);
    }
    CHECK(futureox_sha1_hw_supported() == 0 || futureox_sha1_hw_supported() == 1);
}

static void exercise_platform_bridges() {
    // Shared-memory bounds and fences.
    uint8_t shm[256] = {};
    const uint8_t payload[8] = {1, 2, 3, 4, 5, 6, 7, 8};
    CHECK(futureox_shm_write_bytes(shm, sizeof(shm), 16, payload, sizeof(payload)) == 1);
    uint8_t read_back[8] = {};
    CHECK(futureox_shm_read_bytes(shm, sizeof(shm), 16, read_back, sizeof(read_back)) == 1);
    CHECK(std::memcmp(payload, read_back, sizeof(payload)) == 0);
    CHECK(futureox_shm_write_bytes(shm, sizeof(shm), 253, payload, sizeof(payload)) == 0);
    CHECK(futureox_shm_read_bytes(shm, sizeof(shm), 300, read_back, sizeof(read_back)) == 0);
    CHECK(futureox_os_page_size() >= 4096u);

    // Android NDK font bridge cleanly returns 0 on non-Android hosts.
    const uint16_t sample[1] = {'A'};
    char path[64] = {};
    uint32_t ttc = 0;
    CHECK(futureox_android_match_system_font(
              "sans-serif", 400u, 0, sample, 1, path, sizeof(path), &ttc) == 0u);

#if defined(__APPLE__)
    // Repeated IOSurface create/lookup/write/read/destroy cycles: every
    // retained CoreFoundation handle must be balanced on success and failure.
    for (uint32_t round = 0; round < 24; ++round) {
        FutureoxIoSurfaceSlot* producer = futureox_iosurface_slot_create_rgba8(37u, 19u);
        CHECK(producer != nullptr);
        if (producer == nullptr) continue;
        const uint32_t surface_id = futureox_iosurface_slot_surface_id(producer);
        const size_t bytes_per_row = futureox_iosurface_slot_bytes_per_row(producer);
        const size_t alloc_size = futureox_iosurface_slot_alloc_size(producer);
        CHECK(surface_id != 0u);
        CHECK(bytes_per_row % 64u == 0u);
        CHECK(alloc_size >= bytes_per_row * 19u);
        std::vector<uint8_t> frame(37u * 19u * 4u);
        for (size_t i = 0; i < frame.size(); ++i) {
            frame[i] = static_cast<uint8_t>(i * 73u + round);
        }
        for (int lookup_round = 0; lookup_round < 4; ++lookup_round) {
            FutureoxIoSurfaceSlot* consumer = futureox_iosurface_slot_lookup_rgba8(surface_id);
            CHECK(consumer != nullptr);
            if (consumer == nullptr) continue;
            CHECK(futureox_iosurface_slot_width(consumer) == 37u);
            CHECK(futureox_iosurface_slot_height(consumer) == 19u);
            CHECK(futureox_iosurface_slot_write_linear_rgba8(
                      consumer, frame.data(), frame.size()) == 0);
            std::vector<uint8_t> out(frame.size(), 0);
            CHECK(futureox_iosurface_slot_read_linear_rgba8(
                      consumer, out.data(), out.size()) == 0);
            CHECK(out == frame);
            CHECK(futureox_iosurface_slot_write_linear_rgba8(
                      consumer, frame.data(), frame.size() + 4u) != 0);
            futureox_iosurface_slot_destroy(consumer);
        }
        // Invalid lookup must release internally and return null.
        CHECK(futureox_iosurface_slot_lookup_rgba8(0xFFFFFFFFu) == nullptr);
        futureox_iosurface_slot_destroy(producer);
    }
#endif
}

static void exercise_scanline_and_f16_kernels() {
    // 1. Exponent screening + exact RGBA & Alpha box blur (including edge/tail lengths).
    std::vector<float> rgba_src(67 * 4, 0.25f);
    std::vector<float> rgba_dst(67 * 4, -1.0f);
    CHECK(futureox_cpp_simd_exact_line_by_exponents(rgba_src.data(), rgba_src.size(), 9) == 1);
    rgba_src[130] = 1.5f;
    CHECK(futureox_cpp_simd_exact_line_by_exponents(rgba_src.data(), rgba_src.size(), 9) == 0);
    rgba_src[130] = 0.75f;
    CHECK(futureox_cpp_simd_exact_line_by_exponents(rgba_src.data(), rgba_src.size(), 9) == 1);
    futureox_cpp_simd_box_blur_exact_rgba_f32x4(rgba_src.data(), rgba_dst.data(), 67, 4, 1);
    CHECK(std::isfinite(rgba_dst[0]) && std::isfinite(rgba_dst[66 * 4 + 3]));
    futureox_cpp_simd_box_blur_exact_rgba_f32x4(rgba_src.data(), rgba_dst.data(), 67, 4, 0);
    CHECK(std::isfinite(rgba_dst[0]) && std::isfinite(rgba_dst[66 * 4 + 3]));

    std::vector<float> alpha_src(67, 0.5f);
    std::vector<float> alpha_dst(67, -1.0f);
    futureox_cpp_simd_box_blur_exact_alpha_f32(alpha_src.data(), alpha_dst.data(), 67, 3, 1);
    CHECK(std::fabs(alpha_dst[33] - 0.5f) < 1e-6f);
    futureox_cpp_simd_box_blur_exact_alpha_f32(alpha_src.data(), alpha_dst.data(), 67, 3, 0);
    CHECK(std::fabs(alpha_dst[33] - 0.5f) < 1e-6f);

    // 2. Float32 <-> Float16 conversion including subnormals, Inf, signed zero, and NaN.
    std::vector<float> f32_in(37);
    for (size_t i = 0; i < f32_in.size(); ++i) {
        f32_in[i] = static_cast<float>(i) * 0.125f - 1.5f;
    }
    f32_in[0] = -0.0f;
    f32_in[1] = 1e-6f;
    f32_in[2] = std::numeric_limits<float>::infinity();
    f32_in[3] = std::numeric_limits<float>::quiet_NaN();
    std::vector<uint16_t> f16_buf(f32_in.size(), 0u);
    std::vector<float> f32_out(f32_in.size(), 0.0f);
    futureox_cpp_simd_f32_to_f16(f32_in.data(), f16_buf.data(), f32_in.size());
    futureox_cpp_simd_f16_to_f32(f16_buf.data(), f32_out.data(), f16_buf.size());
    CHECK(f16_buf[0] == 0x8000u);
    CHECK(f16_buf[2] == 0x7c00u);
    CHECK(std::isnan(f32_out[3]));
    CHECK(std::fabs(f32_out[20] - f32_in[20]) < 1e-3f);

    // 3. Masked solid-color Normal Source-Over & opaque-solid row shaders.
    const float color[4] = {0.25f, 0.5f, 0.75f, 1.0f};
    std::vector<float> dst_row(19 * 4, 0.2f);
    std::vector<float> masks(19, 0.0f);
    masks[4] = 0.5f;
    masks[8] = 1.0f;
    masks[9] = 1.0f;
    masks[10] = 1.0f;
    masks[11] = 1.0f;
    masks[18] = 0.25f;
    const size_t n1 = futureox_cpp_simd_shade_solid_normal_masked_f32x4(dst_row.data(), masks.data(), 19, color);
    CHECK(n1 == 6);
    const size_t n2 = futureox_cpp_simd_fill_opaque_solid_masked_f32x4(dst_row.data(), masks.data(), 19, color);
    CHECK(n2 == 6);
    CHECK(dst_row[8 * 4 + 2] == 0.75f);

    // Null / zero-length defensive calls must never dereference.
    CHECK(futureox_cpp_simd_exact_line_by_exponents(nullptr, 0, 5) == 1);
    CHECK(futureox_cpp_simd_exact_line_by_exponents(nullptr, 4, 5) == 0);
    futureox_cpp_simd_box_blur_exact_rgba_f32x4(nullptr, nullptr, 0, 2, 1);
    futureox_cpp_simd_box_blur_exact_alpha_f32(nullptr, nullptr, 0, 2, 1);
    futureox_cpp_simd_f32_to_f16(nullptr, nullptr, 0);
    futureox_cpp_simd_f16_to_f32(nullptr, nullptr, 0);
    CHECK(futureox_cpp_simd_shade_solid_normal_masked_f32x4(nullptr, nullptr, 0, color) == 0);
    CHECK(futureox_cpp_simd_fill_opaque_solid_masked_f32x4(nullptr, nullptr, 0, color) == 0);
}

static void exercise_png_and_box_blur_kernels() {
    // PNG row unfilter: all 5 filter modes + invalid filter fail-closed.
    for (size_t bpp : {size_t{1}, size_t{3}, size_t{4}}) {
        const size_t width = 67u;
        const size_t rows = 5u;
        std::vector<uint8_t> encoded(rows * (width + 1u), 0u);
        for (size_t r = 0; r < rows; ++r) {
            encoded[r * (width + 1u)] = static_cast<uint8_t>(r);
            for (size_t i = 0; i < width; ++i) {
                encoded[r * (width + 1u) + 1u + i] = static_cast<uint8_t>((r * 31u + i * 7u) & 0xFFu);
            }
        }
        std::vector<uint8_t> out(rows * width, 0u);
        CHECK(futureox_simd_png_unfilter_rows(
                  encoded.data(), encoded.size(), width, bpp, out.data(), out.size()) == 0);
        encoded[0] = 5u;
        CHECK(futureox_simd_png_unfilter_rows(
                  encoded.data(), encoded.size(), width, bpp, out.data(), out.size()) != 0);
    }
    CHECK(futureox_simd_png_unfilter_rows(nullptr, 0u, 4u, 4u, nullptr, 0u) != 0);

    // f32 unit-exponent bounds scanner.
    std::vector<float> unit(131u, 0.5f);
    unit[0] = 0.0f;
    unit[130] = 1.0f;
    uint32_t max_bits = 0u;
    uint32_t min_nz = 0u;
    CHECK(futureox_simd_f32_unit_exponent_bounds(unit.data(), unit.size(), &max_bits, &min_nz) == 1);
    CHECK(max_bits == 0x3F800000u);
    CHECK(min_nz == 0x3F000000u);
    unit[65] = -0.0f;
    CHECK(futureox_simd_f32_unit_exponent_bounds(unit.data(), unit.size(), &max_bits, &min_nz) == 0);

    // Exact binary64 RGBA sliding box blur.
    const size_t blur_len = 73u;
    std::vector<float> blur_src(blur_len * 4u);
    std::vector<float> blur_dst(blur_len * 4u, 0.0f);
    for (size_t i = 0; i < blur_src.size(); ++i) {
        blur_src[i] = static_cast<float>(i % 256u) / 255.0f;
    }
    futureox_cpp_simd_box_blur_exact_rgba_f32(blur_src.data(), blur_dst.data(), blur_len, 7u, 0);
    futureox_cpp_simd_box_blur_exact_rgba_f32(blur_src.data(), blur_dst.data(), blur_len, 7u, 1);
    CHECK(std::isfinite(blur_dst[0]) && std::isfinite(blur_dst[blur_len * 4u - 1u]));

    // Premultiplied sRGB8 -> RGBA32F batch conversion.
    const size_t px_count = 67u;
    std::vector<uint8_t> rgba8(px_count * 4u);
    std::vector<float> pm_f32(px_count * 4u, 0.0f);
    for (size_t i = 0; i < rgba8.size(); ++i) {
        rgba8[i] = static_cast<uint8_t>((i * 53u + 11u) & 0xFFu);
    }
    futureox_cpp_simd_premultiplied_srgb8_to_f32(rgba8.data(), pm_f32.data(), px_count);
    CHECK(pm_f32[3] == static_cast<float>(rgba8[3]) / 255.0f);
}

static void exercise_phase2_vector_color_kernels() {
    const uint32_t tier = futureox_cpp_simd_phase2_tier();
    CHECK(tier <= FUTUREOX_PHASE2_TIER_ARM_SVE2);

    // Affine transform (out-of-place & in-place) + fused bounds + cubic batch with tails & NaNs.
    const double m[6] = {0.8660254037844386, 0.5, -0.5, 0.8660254037844386, 42.25, -17.5};
    const size_t n_pts = 131;
    std::vector<double> pts(n_pts * 2), dst(n_pts * 2);
    for (size_t i = 0; i < n_pts; ++i) {
        pts[i * 2] = static_cast<double>(i) * 1.25 - 30.0;
        pts[i * 2 + 1] = static_cast<double>(i) * -0.75 + 12.5;
    }
    futureox_cpp_simd_affine_transform_points_f64(pts.data(), dst.data(), n_pts, m);
    std::vector<double> inplace = pts;
    futureox_cpp_simd_affine_transform_points_f64(inplace.data(), inplace.data(), n_pts, m);
    CHECK(std::memcmp(dst.data(), inplace.data(), n_pts * 2 * sizeof(double)) == 0);
    double bounds[4] = {};
    CHECK(futureox_cpp_simd_affine_bounds_f64(pts.data(), n_pts, m, bounds) == 1);
    CHECK(bounds[0] <= bounds[2] && bounds[1] <= bounds[3]);
    // Null/empty fail-closed checks.
    CHECK(futureox_cpp_simd_affine_bounds_f64(nullptr, 0, m, bounds) == 0);
    futureox_cpp_simd_affine_transform_points_f64(nullptr, nullptr, 0, m);

    const double p0[2] = {0.0, 1.0}, p1[2] = {10.0, 20.0}, p2[2] = {30.0, -5.0}, p3[2] = {50.0, 8.0};
    std::vector<double> ts(35), cubic_out(35 * 2);
    for (size_t i = 0; i < ts.size(); ++i) ts[i] = static_cast<double>(i) / 34.0;
    futureox_cpp_simd_eval_cubic_batch_f64(p0, p1, p2, p3, ts.data(), cubic_out.data(), ts.size());
    CHECK(cubic_out[0] == p0[0] && cubic_out[1] == p0[1]);
    CHECK(cubic_out[(ts.size() - 1) * 2] == p3[0] && cubic_out[(ts.size() - 1) * 2 + 1] == p3[1]);

    // Batch premultiplied_srgb8 + SdrStorage encode (including -0.0, white span, translucent, NaN).
    const size_t n_px = 515;
    std::vector<uint8_t> rgba8(n_px * 4);
    for (size_t i = 0; i < rgba8.size(); ++i) rgba8[i] = static_cast<uint8_t>(i * 53u + 7u);
    std::vector<float> premul(n_px * 4, 0.0f);
    futureox_cpp_simd_premultiplied_srgb8_batch(rgba8.data(), premul.data(), n_px);
    CHECK(premul[(n_px - 1) * 4 + 3] == static_cast<float>(rgba8[(n_px - 1) * 4 + 3]) / 255.0f);

    float thresholds[255];
    for (size_t i = 0; i < 255; ++i) thresholds[i] = static_cast<float>(i + 1) / 256.0f;
    uint8_t coarse[4096];
    for (size_t i = 0; i < 4096; ++i) coarse[i] = static_cast<uint8_t>((i * 255u) / 4096u);
    std::vector<float> lin(35 * 4, 1.0f), enc(35 * 4, 0.0f);
    lin[0] = -0.0f;
    lin[4 * 7 + 3] = 0.5f; // translucent -> flagged
    lin[4 * 19 + 1] = std::numeric_limits<float>::quiet_NaN(); // NaN -> flagged
    std::vector<uint8_t> flags(35, 0u);
    const size_t flagged = futureox_cpp_simd_sdr_storage_encode_f32x4(
        lin.data(), enc.data(), 35, thresholds, coarse, flags.data());
    CHECK(flagged == 2u);
    CHECK(flags[7] == 1u && flags[19] == 1u);
    CHECK(std::signbit(enc[0]) && enc[0] == 0.0f);

    // Transpose gather/scatter (flat surface & row-pointer-array) for RGBA and alpha.
    const size_t stride_px = 29, base_col = 3, cols = 19, height = 21;
    std::vector<float> surf(height * stride_px * 4);
    for (size_t i = 0; i < surf.size(); ++i) surf[i] = static_cast<float>((i * 19u + 3u) % 257u) / 255.0f;
    std::vector<float> col_rgba(cols * height * 4, 0.0f), col_alpha(cols * height, 0.0f);
    std::vector<float> out_surf = surf;
    futureox_cpp_simd_transpose_gather_rgba_f32x4(surf.data(), stride_px, base_col, cols, height, col_rgba.data());
    futureox_cpp_simd_transpose_scatter_rgba_f32x4(col_rgba.data(), cols, height, out_surf.data(), stride_px, base_col);
    CHECK(out_surf == surf);
    futureox_cpp_simd_transpose_gather_alpha_f32(surf.data(), stride_px, base_col, cols, height, col_alpha.data());
    futureox_cpp_simd_transpose_scatter_alpha_f32(col_alpha.data(), cols, height, out_surf.data(), stride_px, base_col);
    CHECK(out_surf == surf);

    std::vector<const float*> row_ro(height);
    std::vector<float*> row_rw(height);
    for (size_t y = 0; y < height; ++y) {
        row_ro[y] = surf.data() + (y * stride_px + base_col) * 4;
        row_rw[y] = out_surf.data() + (y * stride_px + base_col) * 4;
    }
    std::fill(col_rgba.begin(), col_rgba.end(), 0.0f);
    std::fill(col_alpha.begin(), col_alpha.end(), 0.0f);
    futureox_cpp_simd_transpose_gather_rows_rgba_f32x4(row_ro.data(), cols, height, height, col_rgba.data());
    futureox_cpp_simd_transpose_scatter_rows_rgba_f32x4(col_rgba.data(), cols, height, height, row_rw.data());
    CHECK(out_surf == surf);
    futureox_cpp_simd_transpose_gather_rows_alpha_f32(row_ro.data(), cols, height, height, col_alpha.data());
    futureox_cpp_simd_transpose_scatter_rows_alpha_f32(col_alpha.data(), cols, height, height, row_rw.data());
    CHECK(out_surf == surf);
}

static void exercise_wave2_surface_bilinear_tint() {
    // 1. Alpha finiteness & shadow alpha tint row (including -0.0 and extended-range paint).
    std::vector<float> alpha_pixels(19 * 4, 0.25f);
    alpha_pixels[3 * 4 + 3] = -0.0f;
    CHECK(futureox_simd_surface_alpha_all_finite_f32x4(alpha_pixels.data(), 19) == 1);
    alpha_pixels[17 * 4 + 3] = std::numeric_limits<float>::quiet_NaN();
    CHECK(futureox_simd_surface_alpha_all_finite_f32x4(alpha_pixels.data(), 19) == 0);
    alpha_pixels[17 * 4 + 3] = 0.5f;

    const float paint[4] = {-0.25f, 0.5f, 1.5f, 0.75f};
    std::vector<float> tinted_row(19 * 4, 0.0f);
    futureox_simd_shadow_alpha_tint_row_f32x4(alpha_pixels.data(), tinted_row.data(), 19, paint);
    uint32_t neg_zero_bits = 0;
    std::memcpy(&neg_zero_bits, &tinted_row[3 * 4 + 0], sizeof(neg_zero_bits));
    CHECK(neg_zero_bits == 0x80000000u); // -0.25f * +0.0f == -0.0f

    // 2. JPEG 8x8 RGB24 flat-block check/fill & exact 8x8 DCT-II quantize+zigzag.
    std::vector<uint8_t> rgb24(16 * 16 * 3, 0);
    const uint8_t color[3] = {124u, 92u, 215u};
    futureox_simd_rgb24_fill_block(rgb24.data(), 16 * 3, 8, 8, color);
    CHECK(futureox_simd_rgb24_block_is_flat(rgb24.data(), 16 * 3, 8, 8) == 1);
    rgb24[(7 * 16 + 7) * 3 + 2] ^= 1u;
    CHECK(futureox_simd_rgb24_block_is_flat(rgb24.data(), 16 * 3, 8, 8) == 0);
    CHECK(futureox_simd_rgb24_block_is_flat(nullptr, 24, 8, 8) == 0);

    double block[64];
    double cos_tab[64];
    double cos_tab_t[64];
    uint8_t quant[64];
    int16_t zz[64];
    for (size_t i = 0; i < 64; ++i) {
        block[i] = static_cast<double>(static_cast<int>(i) - 32);
        cos_tab[i] = (i % 9 == 0) ? 0.3535533905932738 : 0.125;
        quant[i] = static_cast<uint8_t>((i % 16) + 1);
    }
    for (size_t u = 0; u < 8; ++u) {
        for (size_t x = 0; x < 8; ++x) {
            cos_tab_t[x * 8 + u] = cos_tab[u * 8 + x];
        }
    }
    futureox_simd_dct8x8_quantize_zigzag_f64(block, cos_tab, cos_tab_t, quant, zz);
    CHECK(zz[0] >= -1023 && zz[0] <= 1023);
    // Special binary64 inputs and quant=0 must stay memory-safe and clamped.
    double special_cos[64];
    double special_cos_t[64];
    double special_block[64];
    uint8_t special_quant[64];
    for (size_t i = 0; i < 64; ++i) {
        special_cos[i] = (i % 5 == 0) ? std::numeric_limits<double>::quiet_NaN()
                          : (i % 5 == 1) ? std::numeric_limits<double>::infinity()
                          : (i % 5 == 2) ? -0.0
                          : (i % 5 == 3) ? 1e300
                                         : 0.125;
        special_block[i] = (i % 7 == 0) ? -0.0
                           : (i % 7 == 1) ? std::numeric_limits<double>::infinity()
                           : (i % 7 == 2) ? std::numeric_limits<double>::quiet_NaN()
                           : (i % 7 == 3) ? -1e300
                                          : static_cast<double>(static_cast<int>(i) - 32);
        special_quant[i] = (i % 3 == 0) ? 0u : 255u;
    }
    for (size_t u = 0; u < 8; ++u) {
        for (size_t x = 0; x < 8; ++x) {
            special_cos_t[x * 8 + u] = special_cos[u * 8 + x];
        }
    }
    futureox_simd_dct8x8_quantize_zigzag_f64(
        special_block, special_cos, special_cos_t, special_quant, zz);
    for (size_t i = 0; i < 64; ++i) {
        CHECK(zz[i] >= -1023 && zz[i] <= 1023);
    }
    int16_t sentinel[64];
    int16_t out_guard[64];
    for (size_t i = 0; i < 64; ++i) sentinel[i] = static_cast<int16_t>(0x5A5A);
    std::memcpy(out_guard, sentinel, sizeof(out_guard));
    futureox_simd_dct8x8_quantize_zigzag_f64(nullptr, cos_tab, cos_tab_t, quant, out_guard);
    futureox_simd_dct8x8_quantize_zigzag_f64(block, nullptr, cos_tab_t, quant, out_guard);
    futureox_simd_dct8x8_quantize_zigzag_f64(block, cos_tab, nullptr, quant, out_guard);
    futureox_simd_dct8x8_quantize_zigzag_f64(block, cos_tab, cos_tab_t, nullptr, out_guard);
    futureox_simd_dct8x8_quantize_zigzag_f64(block, cos_tab, cos_tab_t, quant, nullptr);
    CHECK(std::memcmp(out_guard, sentinel, sizeof(out_guard)) == 0);

    // 3. Certified bilinear RGBA single & row + fused surface tint.
    const float c0[4] = {-0.0f, 0.25f, 0.5f, 1.0f};
    const float c1[4] = {0.5f, 0.75f, 0.25f, 0.5f};
    const float c2[4] = {1.0f, 0.0f, 0.75f, 0.25f};
    const float c3[4] = {0.25f, 0.5f, 1.0f, 0.75f};
    float out_px[4] = {};
    CHECK(futureox_cpp_simd_bilinear_certified_rgba_f32(c0, c1, c2, c3, 0.25f, 0.75f, out_px) == 0xFu);
    CHECK(futureox_cpp_simd_bilinear_certified_rgba_f32(c0, c1, c2, c3, -0.1f, 0.5f, out_px) == 0u);

    std::vector<float> src_img(8 * 4 * 4, 0.5f);
    src_img[(1 * 8 + 3) * 4 + 1] = std::numeric_limits<float>::quiet_NaN();
    const int32_t ix_buf[5] = {-1, 0, 2, 6, 7};
    const float u_buf[5] = {0.5f, 0.25f, 0.5f, 0.25f, 0.5f};
    std::vector<float> dst_row(5 * 4, 0.0f);
    std::vector<uint8_t> retry(5, 0xAAu);
    const size_t retries = futureox_cpp_simd_bilinear_row_certified_f32x4(
        src_img.data(), 8, 4, 1, 0.5f, ix_buf, u_buf, 5, 0.8f, dst_row.data(), retry.data());
    CHECK(retries == 3u); // ix=-1, ix=2 (hits NaN at x=3), ix=7 (out of bounds)
    CHECK(retry[1] == 0u && retry[3] == 0u);

    std::vector<float> tint_surf(17 * 4, 0.4f);
    tint_surf[0 * 4 + 3] = 0.0f;
    tint_surf[1 * 4 + 3] = std::numeric_limits<float>::quiet_NaN();
    const float tint[4] = {0.25f, 0.5f, 0.75f, 0.5f};
    CHECK(futureox_cpp_simd_apply_tint_f32x4(tint_surf.data(), 17, tint, FUTUREOX_TINT_MODE_NORMAL, 0) == 1);
    CHECK(futureox_cpp_simd_apply_tint_f32x4(tint_surf.data(), 17, tint, FUTUREOX_TINT_MODE_NORMAL, 1) == 1);
    CHECK(futureox_cpp_simd_apply_tint_f32x4(tint_surf.data(), 17, tint, FUTUREOX_TINT_MODE_PLUS_LIGHTER, 1) == 1);
    CHECK(futureox_cpp_simd_apply_tint_f32x4(tint_surf.data(), 17, tint, 99u, 0) == 0);
    CHECK(tint_surf[0 * 4 + 0] == 0.4f);
    CHECK(std::isnan(tint_surf[1 * 4 + 3]));
}

static void exercise_image_row_kernels() {
    // Empty calls with null pointers must not dereference.
    futureox_cpp_simd_rgb8_to_rgba8(nullptr, nullptr, 0);
    futureox_cpp_simd_ga8_to_rgba8(nullptr, nullptr, 0);
    futureox_cpp_simd_gray8_to_rgba8(nullptr, nullptr, 0);

    const uint8_t rgb[] = {
        1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15,
        16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27,
    };
    uint8_t rgba_rgb[36 + 4];
    std::memset(rgba_rgb, 0xCC, sizeof(rgba_rgb));
    futureox_cpp_simd_rgb8_to_rgba8(rgb, rgba_rgb, 9);
    for (size_t i = 0; i < 9; ++i) {
        CHECK(rgba_rgb[i * 4] == rgb[i * 3]);
        CHECK(rgba_rgb[i * 4 + 1] == rgb[i * 3 + 1]);
        CHECK(rgba_rgb[i * 4 + 2] == rgb[i * 3 + 2]);
        CHECK(rgba_rgb[i * 4 + 3] == 0xFF);
    }
    CHECK(rgba_rgb[36] == 0xCC && rgba_rgb[39] == 0xCC);

    const uint8_t ga[] = {9, 8, 7, 6, 5, 4, 3, 2, 1, 0, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20};
    uint8_t rgba_ga[40 + 4];
    std::memset(rgba_ga, 0xAA, sizeof(rgba_ga));
    futureox_cpp_simd_ga8_to_rgba8(ga, rgba_ga, 7);
    for (size_t i = 0; i < 7; ++i) {
        CHECK(rgba_ga[i * 4] == ga[i * 2]);
        CHECK(rgba_ga[i * 4 + 1] == ga[i * 2]);
        CHECK(rgba_ga[i * 4 + 3] == ga[i * 2 + 1]);
    }
    CHECK(rgba_ga[28] == 0xAA);

    const uint8_t gray[] = {0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 255};
    uint8_t rgba_gray[17 * 4 + 4];
    std::memset(rgba_gray, 0x55, sizeof(rgba_gray));
    futureox_cpp_simd_gray8_to_rgba8(gray, rgba_gray, 17);
    for (size_t i = 0; i < 17; ++i) {
        CHECK(rgba_gray[i * 4] == gray[i]);
        CHECK(rgba_gray[i * 4 + 1] == gray[i]);
        CHECK(rgba_gray[i * 4 + 3] == 0xFF);
    }
    CHECK(rgba_gray[68] == 0x55);

    const uint8_t be16[] = {0x12, 0x34, 0xFF, 0x00, 0x00, 0x00, 0xAB, 0xCD, 0x7F, 0xFF};
    uint16_t host_words[5 + 2];
    std::memset(host_words, 0xCC, sizeof(host_words));
    futureox_cpp_simd_u16be_to_native(be16, host_words, 5);
    CHECK(host_words[0] == 0x1234);
    CHECK(host_words[1] == 0xFF00);
    CHECK(host_words[2] == 0x0000);
    CHECK(host_words[3] == 0xABCD);
    CHECK(host_words[4] == 0x7FFF);
    CHECK(host_words[5] == 0xCCCC && host_words[6] == 0xCCCC);

    const uint8_t rgba8[] = {0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17};
    uint8_t rgba16be[18 * 2 + 4];
    std::memset(rgba16be, 0x77, sizeof(rgba16be));
    futureox_cpp_simd_rgba8_to_rgba16be(rgba8, rgba16be, 18);
    for (size_t i = 0; i < 18; ++i) {
        CHECK(rgba16be[i * 2] == rgba8[i]);
        CHECK(rgba16be[i * 2 + 1] == rgba8[i]);
    }
    CHECK(rgba16be[36] == 0x77 && rgba16be[39] == 0x77);
}

static void exercise_figma_gradient_field() {
    const float u_values[] = {0.0f, 0.25f, 1.0f};
    const float v_values[] = {0.0f, 0.5f};
    const uint32_t x_phases[] = {0, 1, 1};
    const uint32_t y_phases[] = {0, 1};
    const float table[] = {0.1f, -0.2f, 0.3f, 0.4f};
    float out[3 * 2 * 4];
    for (uint32_t direction = 0; direction < 8; ++direction) {
        CHECK(futureox_cpp_simd_figma_gradient_dense_field(
                  out, 3, 2, direction, u_values, v_values,
                  x_phases, y_phases, table, 2) == 0);
        CHECK(out[2] == 0.0f && out[3] == 0.0f);
    }
    CHECK(futureox_cpp_simd_figma_gradient_dense_field(
              nullptr, 0, 0, 0, nullptr, nullptr, nullptr, nullptr, nullptr, 0) == 0);
    const float bad_u[] = {std::numeric_limits<float>::infinity()};
    CHECK(futureox_cpp_simd_figma_gradient_dense_field(
              out, 1, 1, 0, bad_u, v_values, x_phases, y_phases, table, 2) == 1);
}

int main() {
    exercise_cpu_feature_detector();
    exercise_host_topology();
    exercise_pixel_and_buffer_kernels();
    exercise_scanline_and_f16_kernels();
    exercise_png_and_box_blur_kernels();
    exercise_phase2_vector_color_kernels();
    exercise_scanners_and_sha();
    exercise_wave2_surface_bilinear_tint();
    exercise_image_row_kernels();
    exercise_figma_gradient_field();
    exercise_platform_bridges();
    if (failures != 0) {
        std::fprintf(stderr, "native memory smoke failed: %d check(s)\n", failures);
        return 1;
    }
    std::printf("native memory smoke passed\n");
    return 0;
}
