// Independent portable oracle for the native C row encoder and the optional
// Apple arm64 experiment. This executable has no production dependencies.
#include <algorithm>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <vector>

extern "C" size_t futureox_rgba8_blocks(const float *, uint8_t *, size_t);
#if defined(__APPLE__) && defined(__aarch64__)
extern "C" void by_asm(const float *, uint8_t *, size_t);
#endif

static uint8_t channel(float v) {
    float scaled = std::clamp(v, 0.f, 1.f) * 255.f;
    return scaled >= .5f ? static_cast<uint8_t>(scaled + .5f) : 0;
}
static void reference(const float *p, uint8_t *out, size_t n) {
    for (size_t i = 0; i < n; ++i, p += 4, out += 4) {
        const float a = p[3];
        out[3] = channel(a);
        for (int k = 0; k < 3; k++)
            out[k] = out[3] ? channel(a == 1.f ? p[k] : p[k] / a) : 0;
    }
}
static void simd(const float *p, uint8_t *out, size_t n) {
    const size_t used = futureox_rgba8_blocks(p, out, n & ~size_t(3));
    reference(p + used*4, out + used*4, n - used);
}

int main() {
    constexpr size_t count = 1920 * 1080 + 3;
    std::vector<float> src(count * 4);
    std::vector<uint8_t> oracle(count * 4), result(count * 4 + 2, 0xa5);
    uint32_t seed = 0x593aa001;
    const auto next = [&] {
        seed ^= seed << 13; seed ^= seed >> 17; seed ^= seed << 5;
        return seed;
    };
    using Fn = void (*)(const float *, uint8_t *, size_t);
    const struct { const char *name; Fn encode; } methods[] = {
        {"cpp", reference}, {"c", simd},
#if defined(__APPLE__) && defined(__aarch64__)
        {"asm", [](const float *p, uint8_t *dst, size_t n) {
            const size_t k = n & ~size_t(3);
            by_asm(p, dst, k);
            reference(p + k*4, dst + k*4, n - k);
        }},
#endif
    };
    for (int mode = 0; mode < 3; ++mode) {
        for (size_t i = 0; i < count; ++i) {
            auto p = src.data() + i*4;
            if (mode == 0) {
                for (int j = 0; j < 4; ++j) {
                    const auto bits = next();
                    std::memcpy(p + j, &bits, sizeof(bits));
                }
            } else {
                p[3] = mode == 1 ? 1.f : (next() >> 8) / 16777216.f;
                for (int j = 0; j < 3; ++j) p[j] = ((next() >> 8) / 16777216.f) * p[3];
            }
        }
        reference(src.data(), oracle.data(), count);
        for (const auto &method : methods) {
            std::vector<double> samples;
            for (int r = 0; r < (mode ? 11 : 1); ++r) {
                std::fill(result.begin()+1, result.end()-1, 0x55);
                const auto start = std::chrono::steady_clock::now();
                method.encode(src.data(), result.data()+1, count);
                const auto end = std::chrono::steady_clock::now();
                if (result.front() != 0xa5 || result.back() != 0xa5 ||
                    !std::equal(oracle.begin(), oracle.end(), result.begin()+1)) {
                    std::fprintf(stderr, "pixel mismatch in %s, case %d\n", method.name, mode);
                    return 1;
                }
                if (r >= 2) samples.push_back(std::chrono::duration<double,std::milli>(end-start).count());
            }
            std::sort(samples.begin(), samples.end());
            std::printf("%s case=%d verified=%zu", method.name, mode, count);
            if (!samples.empty()) std::printf(" p50_ms=%.3f", samples[samples.size()/2]);
            std::puts("");
        }
    }
}
