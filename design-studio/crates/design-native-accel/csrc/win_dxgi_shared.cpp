#include "win_dxgi_shared.hpp"

#if defined(_WIN32)
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#include <windows.h>
#include <d3d12.h>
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

namespace {

// Use SDK interfaces even with the dynamically loaded DLL. In particular,
// CreateReservedResource and CreateSharedHandle are adjacent vtable slots
// with completely different ABIs. Explicit IIDs avoid a link to dxguid.lib.
// IID_ID3D12Device = {189819f1-1db6-4b57-be54-1821339b85f7}
static constexpr GUID kIidId3d12Device = {
    0x189819f1u, 0x1db6u, 0x4b57u, {0xbe, 0x54, 0x18, 0x21, 0x33, 0x9b, 0x85, 0xf7}
};
// IID_ID3D12Resource = {696442be-a72e-4059-bc79-5b5c98040fad}
static constexpr GUID kIidId3d12Resource = {
    0x696442beu, 0xa72eu, 0x4059u, {0xbc, 0x79, 0x5b, 0x5c, 0x98, 0x04, 0x0f, 0xad}
};

struct WinD3D12SharedTextureSlot {
    HMODULE d3d12_mod;
    ID3D12Device* device;
    ID3D12Resource* resource;
    HANDLE nt_handle;
};

} // namespace

extern "C" void* futureox_win_d3d12_shared_texture_create(
    uint32_t width,
    uint32_t height,
    const uint16_t* wide_nt_name,
    FutureoxWinD3D12SharedTextureDesc* out_desc
) {
    if (width == 0 || height == 0 || width > 16384 || height > 16384 || out_desc == nullptr) {
        return nullptr;
    }
    memset(out_desc, 0, sizeof(*out_desc));
    HMODULE mod = LoadLibraryExW(L"d3d12.dll", nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (mod == nullptr) {
        return nullptr;
    }
    // Avoid cast-function-type warnings across MinGW/Clang via memcpy.
    FARPROC raw_create = GetProcAddress(mod, "D3D12CreateDevice");
    if (raw_create == nullptr) {
        FreeLibrary(mod);
        return nullptr;
    }
    decltype(&D3D12CreateDevice) create_device = nullptr;
    memcpy(&create_device, &raw_create, sizeof(create_device));

    void* dev_raw = nullptr;
    if (FAILED(create_device(nullptr, D3D_FEATURE_LEVEL_11_0, kIidId3d12Device, &dev_raw)) || !dev_raw) {
        FreeLibrary(mod);
        return nullptr;
    }
    auto* device = static_cast<ID3D12Device*>(dev_raw);
    D3D12_HEAP_PROPERTIES heap_props{};
    heap_props.Type = D3D12_HEAP_TYPE_DEFAULT;
    heap_props.CreationNodeMask = 1u;
    heap_props.VisibleNodeMask = 1u;

    D3D12_RESOURCE_DESC rdesc{};
    rdesc.Dimension = D3D12_RESOURCE_DIMENSION_TEXTURE2D;
    rdesc.Width = width;
    rdesc.Height = height;
    rdesc.DepthOrArraySize = 1;
    rdesc.MipLevels = 1;
    rdesc.Format = DXGI_FORMAT_R8G8B8A8_UNORM;
    rdesc.SampleDesc.Count = 1;
    rdesc.Layout = D3D12_TEXTURE_LAYOUT_UNKNOWN;
    rdesc.Flags = static_cast<D3D12_RESOURCE_FLAGS>(
        D3D12_RESOURCE_FLAG_ALLOW_RENDER_TARGET | D3D12_RESOURCE_FLAG_ALLOW_SIMULTANEOUS_ACCESS);
    void* res_raw = nullptr;
    if (FAILED(device->CreateCommittedResource(&heap_props, D3D12_HEAP_FLAG_SHARED, &rdesc,
                                               D3D12_RESOURCE_STATE_COMMON, nullptr,
                                               kIidId3d12Resource, &res_raw)) || !res_raw) {
        device->Release();
        FreeLibrary(mod);
        return nullptr;
    }
    auto* resource = static_cast<ID3D12Resource*>(res_raw);
    HANDLE nt_handle = nullptr;
    if (FAILED(device->CreateSharedHandle(resource, nullptr, GENERIC_ALL,
                                          reinterpret_cast<LPCWSTR>(wide_nt_name),
                                          &nt_handle)) || !nt_handle) {
        resource->Release();
        device->Release();
        FreeLibrary(mod);
        return nullptr;
    }
    auto* slot = static_cast<WinD3D12SharedTextureSlot*>(
        malloc(sizeof(WinD3D12SharedTextureSlot))
    );
    if (slot == nullptr) {
        CloseHandle(nt_handle);
        resource->Release();
        device->Release();
        FreeLibrary(mod);
        return nullptr;
    }
    slot->d3d12_mod = mod;
    slot->device = device;
    slot->resource = resource;
    slot->nt_handle = nt_handle;

    out_desc->nt_handle = static_cast<uint64_t>(reinterpret_cast<uintptr_t>(nt_handle));
    out_desc->width = width;
    out_desc->height = height;
    out_desc->dxgi_format = 28u; // DXGI_FORMAT_R8G8B8A8_UNORM
    out_desc->row_pitch = ((width * 4u) + 255u) & ~255u;
    return slot;
}

extern "C" void futureox_win_d3d12_shared_texture_destroy(void* texture_handle) {
    if (texture_handle == nullptr) {
        return;
    }
    auto* slot = static_cast<WinD3D12SharedTextureSlot*>(texture_handle);
    if (slot->nt_handle != nullptr) {
        CloseHandle(slot->nt_handle);
    }
    if (slot->resource != nullptr) {
        slot->resource->Release();
    }
    if (slot->device != nullptr) {
        slot->device->Release();
    }
    if (slot->d3d12_mod != nullptr) {
        FreeLibrary(slot->d3d12_mod);
    }
    free(slot);
}

#endif // _WIN32
