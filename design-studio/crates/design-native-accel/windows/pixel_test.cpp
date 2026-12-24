#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include "pixels.h"
#include <cstdio>

#define CHECK(expr) do { if (!(expr)) { std::fprintf(stderr, "failed at line %d\n", __LINE__); return 1; } } while (0)

int main() {
    SYSTEM_INFO info{};
    GetSystemInfo(&info);
    const size_t page = info.dwPageSize;
    // Each row ends directly before an inaccessible page. Exercise both
    // short tails and unaligned addresses without granting SIMD any padding.
    auto* base = static_cast<uint8_t*>(VirtualAlloc(nullptr, 4 * page, MEM_RESERVE, PAGE_NOACCESS));
    CHECK(base);
    CHECK(VirtualAlloc(base, page, MEM_COMMIT, PAGE_READWRITE));
    CHECK(VirtualAlloc(base + 2 * page, page, MEM_COMMIT, PAGE_READWRITE));
    for (unsigned c = 1; c <= 3; ++c) {
        CHECK(futureox_expand_rgba8(nullptr, 0, c, nullptr, 0));
        for (size_t n = 1; n <= 513; ++n) {
            auto* src = base + page - n * c;
            auto* dst = base + 3 * page - n * 4;
            for (size_t i = 0; i < n * c; ++i) src[i] = static_cast<uint8_t>(i * 73 + n);
            dst[-1] = 0xAB;
            CHECK(futureox_expand_rgba8(src, n * c, c, dst, 4 * n));
            CHECK(dst[-1] == 0xAB);
            for (size_t i = 0; i < n; ++i) {
                for (size_t j = 0; j < 3; ++j)
                    CHECK(dst[i * 4 + j] == src[i * c + (c == 3 ? j : 0)]);
                CHECK(dst[i * 4 + 3] == (c == 2 ? src[i * c + 1] : 255));
            }
        }
    }
    base[1] = 17;
    CHECK(!futureox_expand_rgba8(base, 6, 3, base + 1, 8));
    CHECK(!futureox_expand_rgba8(base, 3, 0, base + 1, 4));
    CHECK(!futureox_expand_rgba8(base + 16, 3, 2, base + 1, 4));
    CHECK(!futureox_expand_rgba8(base + 16, 6, 3, base + 1, 7));
    CHECK(!futureox_expand_rgba8(nullptr, 3, 3, base + 1, 4));
    CHECK(base[1] == 17);
    CHECK(VirtualFree(base, 0, MEM_RELEASE));
}
