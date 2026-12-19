// Shared cross-language ABI layout contract for `futureox-design-native-accel`.
//
// Included by both platform outline extractors (`coretext_outline.c` on Apple
// and `dwrite_outline.cpp` on Windows) so the C/C++ command layout cannot drift
// from the Rust `outline_abi::RawOutlineCmd` definition in `src/lib.rs`.
#ifndef FUTUREOX_NATIVE_ACCEL_ABI_LAYOUT_H
#define FUTUREOX_NATIVE_ACCEL_ABI_LAYOUT_H

#include <stddef.h>
#include <stdint.h>

#if defined(__cplusplus)
#define FUTUREOX_NATIVE_ABI_ASSERT(cond, msg) static_assert(cond, msg)
#define FUTUREOX_NATIVE_ABI_ALIGNOF(type) alignof(type)
#elif defined(__STDC_VERSION__) && __STDC_VERSION__ >= 201112L
#define FUTUREOX_NATIVE_ABI_ASSERT(cond, msg) _Static_assert(cond, msg)
#define FUTUREOX_NATIVE_ABI_ALIGNOF(type) _Alignof(type)
#else
#define FUTUREOX_NATIVE_ABI_ASSERT(cond, msg)
#define FUTUREOX_NATIVE_ABI_ALIGNOF(type) 1
#endif

// One glyph outline segment passed from the platform text stack to Rust:
// `#[repr(C)] struct RawOutlineCmd { opcode: u8, _pad: [u8; 3], coords: [f32; 6] }`.
// Total size is 28 bytes with 4-byte alignment on 32-bit and 64-bit targets.
typedef struct FutureoxOutlineCmd {
    uint8_t opcode;
    uint8_t _pad[3];
    float coords[6];
} FutureoxOutlineCmd;

FUTUREOX_NATIVE_ABI_ASSERT(sizeof(FutureoxOutlineCmd) == 28,
                           "FutureoxOutlineCmd size must be 28 bytes");
FUTUREOX_NATIVE_ABI_ASSERT(FUTUREOX_NATIVE_ABI_ALIGNOF(FutureoxOutlineCmd) == 4,
                           "FutureoxOutlineCmd alignment must be 4 bytes");
FUTUREOX_NATIVE_ABI_ASSERT(offsetof(FutureoxOutlineCmd, opcode) == 0,
                           "FutureoxOutlineCmd.opcode must be at offset 0");
FUTUREOX_NATIVE_ABI_ASSERT(offsetof(FutureoxOutlineCmd, _pad) == 1,
                           "FutureoxOutlineCmd._pad must be at offset 1");
FUTUREOX_NATIVE_ABI_ASSERT(offsetof(FutureoxOutlineCmd, coords) == 4,
                           "FutureoxOutlineCmd.coords must be at offset 4");

#endif // FUTUREOX_NATIVE_ACCEL_ABI_LAYOUT_H
