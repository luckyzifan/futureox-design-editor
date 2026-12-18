// Hardware-accelerated FIPS 180-4 SHA-256 C11 engine (`futureox-design-native-accel`).
// Dispatches at runtime to ARMv8-A Cryptography Extensions (`vsha256hq_u32`) on
// ARM64 (macOS Apple Silicon, Linux ARM64, Windows ARM64) and Intel/AMD SHA-NI
// (`_mm_sha256rnds2_epu32`) on x86_64, with a bit-identical portable C11 fallback.
#ifndef FUTUREOX_SHA256_HW_H
#define FUTUREOX_SHA256_HW_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Returns 1 when hardware SHA-256 instructions (ARMv8 Crypto or x86_64 SHA-NI)
// are available on the current CPU, 0 otherwise.
int futureox_sha256_hw_supported(void);

// Compute exact 32-byte FIPS 180-4 SHA-256 digest using hardware instructions
// when supported, otherwise the portable scalar implementation.
void futureox_sha256_digest(const uint8_t* data, size_t len, uint8_t out32[32]);

// Advance a SHA-256 chaining state by `num_blocks` complete 64-byte blocks
// (no padding). `allow_hw` = 0 forces the portable scalar rounds; otherwise
// hardware rounds are used when detected.
void futureox_sha256_blocks(uint32_t state[8], const uint8_t* data, size_t num_blocks, int allow_hw);

// Incremental FIPS 180-4 streaming state. `state` must start from the standard
// H256 IV, `block` is a 64-byte scratch buffer and `filled` starts at 0.
void futureox_sha256_stream_update(
    uint32_t state[8],
    uint8_t block[64],
    size_t* filled,
    uint64_t* length,
    int allow_hw,
    const uint8_t* data,
    size_t data_len
);

// Finalize a streaming state (without mutating the caller's state/block
// buffers) into the 32-byte digest.
void futureox_sha256_stream_finalize(
    uint32_t state[8],
    const uint8_t block[64],
    size_t filled,
    uint64_t length,
    int allow_hw,
    uint8_t out32[32]
);

// Portable C11 scalar FIPS 180-4 SHA-256 reference oracle.
void futureox_sha256_scalar(const uint8_t* data, size_t len, uint8_t out32[32]);

// Digest produced by the pre-fix x86 SHA-NI message schedule (#2907). Used
// only to verify/migrate persisted native records; never for new digests.
void futureox_sha256_legacy_shani(const uint8_t* data, size_t len, uint8_t out32[32]);

#ifdef __cplusplus
}
#endif

#endif // FUTUREOX_SHA256_HW_H
