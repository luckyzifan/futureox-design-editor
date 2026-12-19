#include "win_dxgi_shared.hpp"

#if defined(_WIN32)
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <stdlib.h>
#include <string.h>

namespace {

struct WinDxgiShmHandle {
    HANDLE mapping;
    void* view;
    size_t capacity;
};

} // namespace

extern "C" void* futureox_win_dxgi_shm_create(
    const uint16_t* wide_name,
    size_t byte_capacity
) {
    if (wide_name == nullptr || byte_capacity == 0) {
        return nullptr;
    }
    const uint64_t cap64 = static_cast<uint64_t>(byte_capacity);
    const DWORD high = static_cast<DWORD>(cap64 >> 32);
    const DWORD low = static_cast<DWORD>(cap64 & 0xFFFFFFFFULL);
    HANDLE mapping = CreateFileMappingW(
        INVALID_HANDLE_VALUE,
        nullptr,
        PAGE_READWRITE,
        high,
        low,
        reinterpret_cast<LPCWSTR>(wide_name)
    );
    if (mapping == nullptr) {
        return nullptr;
    }
    if (GetLastError() == ERROR_ALREADY_EXISTS) {
        CloseHandle(mapping);
        return nullptr;
    }
    void* view = MapViewOfFile(mapping, FILE_MAP_READ | FILE_MAP_WRITE, 0, 0, byte_capacity);
    if (view == nullptr) {
        CloseHandle(mapping);
        return nullptr;
    }
    MEMORY_BASIC_INFORMATION mbi;
    memset(&mbi, 0, sizeof(mbi));
    if (VirtualQuery(view, &mbi, sizeof(mbi)) == 0 || mbi.RegionSize < byte_capacity) {
        UnmapViewOfFile(view);
        CloseHandle(mapping);
        return nullptr;
    }
    auto* slot = static_cast<WinDxgiShmHandle*>(malloc(sizeof(WinDxgiShmHandle)));
    if (slot == nullptr) {
        UnmapViewOfFile(view);
        CloseHandle(mapping);
        return nullptr;
    }
    slot->mapping = mapping;
    slot->view = view;
    slot->capacity = mbi.RegionSize;
    return slot;
}

extern "C" void* futureox_win_dxgi_shm_open(const uint16_t* wide_name) {
    if (wide_name == nullptr) {
        return nullptr;
    }
    HANDLE mapping = OpenFileMappingW(
        FILE_MAP_READ | FILE_MAP_WRITE,
        FALSE,
        reinterpret_cast<LPCWSTR>(wide_name)
    );
    if (mapping == nullptr) {
        return nullptr;
    }
    void* view = MapViewOfFile(mapping, FILE_MAP_READ | FILE_MAP_WRITE, 0, 0, 0);
    if (view == nullptr) {
        CloseHandle(mapping);
        return nullptr;
    }
    MEMORY_BASIC_INFORMATION mbi;
    memset(&mbi, 0, sizeof(mbi));
    if (VirtualQuery(view, &mbi, sizeof(mbi)) == 0 || mbi.RegionSize == 0) {
        UnmapViewOfFile(view);
        CloseHandle(mapping);
        return nullptr;
    }
    auto* slot = static_cast<WinDxgiShmHandle*>(malloc(sizeof(WinDxgiShmHandle)));
    if (slot == nullptr) {
        UnmapViewOfFile(view);
        CloseHandle(mapping);
        return nullptr;
    }
    slot->mapping = mapping;
    slot->view = view;
    slot->capacity = mbi.RegionSize;
    return slot;
}

extern "C" size_t futureox_win_dxgi_shm_capacity(const void* slot_handle) {
    if (slot_handle == nullptr) {
        return 0;
    }
    const auto* slot = static_cast<const WinDxgiShmHandle*>(slot_handle);
    return slot->capacity;
}

extern "C" int futureox_win_dxgi_shm_write(
    void* slot_handle,
    const uint8_t* src_rgba,
    size_t byte_len
) {
    if (slot_handle == nullptr || src_rgba == nullptr || byte_len == 0) {
        return -1;
    }
    auto* slot = static_cast<WinDxgiShmHandle*>(slot_handle);
    if (byte_len > slot->capacity) {
        return -2;
    }
    memcpy(slot->view, src_rgba, byte_len);
    MemoryBarrier();
    return 0;
}

extern "C" int futureox_win_dxgi_shm_read(
    const void* slot_handle,
    uint8_t* dst_rgba,
    size_t byte_len
) {
    if (slot_handle == nullptr || dst_rgba == nullptr || byte_len == 0) {
        return -1;
    }
    const auto* slot = static_cast<const WinDxgiShmHandle*>(slot_handle);
    if (byte_len > slot->capacity) {
        return -2;
    }
    MemoryBarrier();
    memcpy(dst_rgba, slot->view, byte_len);
    return 0;
}

extern "C" void futureox_win_dxgi_shm_destroy(void* slot_handle) {
    if (slot_handle == nullptr) {
        return;
    }
    auto* slot = static_cast<WinDxgiShmHandle*>(slot_handle);
    if (slot->view != nullptr) {
        UnmapViewOfFile(slot->view);
    }
    if (slot->mapping != nullptr) {
        CloseHandle(slot->mapping);
    }
    free(slot);
}

#endif // _WIN32
