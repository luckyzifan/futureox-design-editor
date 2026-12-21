// Hardware-accelerated FIPS 180-4 SHA-1 C11 engine (`futureox-design-native-accel`).
// Dispatches at runtime to ARMv8-A Cryptography Extensions (`vsha1cq_u32` etc.)
// on ARM64 (macOS Apple Silicon, Linux ARM64) and Intel/AMD SHA extensions
// (`_mm_sha1rnds4_epu32` etc.) on x86_64, with a bit-identical portable C11
// scalar fallback.
#ifndef FUTUREOX_SHA1_HW_H
#define FUTUREOX_SHA1_HW_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Returns 1 when hardware SHA-1 instructions (ARMv8 SHA1 crypto extension or
// x86_64 SHA + SSSE3 + SSE4.1) are available on the current CPU, 0 otherwise.
int futureox_sha1_hw_supported(void);

// Compute exact 20-byte FIPS 180-4 SHA-1 digest using hardware instructions
// when supported, otherwise the portable scalar implementation.
// `data` may be NULL only when `len == 0`; `out20` may be NULL (no-op).
void futureox_sha1_digest(const uint8_t* data, size_t len, uint8_t out20[20]);

// Portable C11 scalar FIPS 180-4 SHA-1 reference oracle.
void futureox_sha1_scalar(const uint8_t* data, size_t len, uint8_t out20[20]);

#ifdef __cplusplus
}
#endif

#endif // FUTUREOX_SHA1_HW_H
