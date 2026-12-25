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

namespace {

// Minimal ABI-stable COM vtable subset for D3D12 shared RGBA8 render target
// allocation + NT shared handle export (`ID3D12Device::CreateCommittedResource`
// and `ID3D12Device::CreateSharedHandle`) so MSVC and Zig MinGW compile cleanly
// with zero static d3d12.lib requirement.
struct D3D12Guid {
    uint32_t data1;
    uint16_t data2;
    uint16_t data3;
    uint8_t data4[8];
};

// IID_ID3D12Device = {189819f1-1db6-4b57-be54-1821339b85f7}
static constexpr D3D12Guid kIidId3d12Device = {
    0x189819f1u, 0x1db6u, 0x4b57u, {0xbe, 0x54, 0x18, 0x21, 0x33, 0x9b, 0x85, 0xf7}
};
// IID_ID3D12Resource = {696442be-a72e-4059-bc79-5b5c98040fad}
static constexpr D3D12Guid kIidId3d12Resource = {
    0x696442beu, 0xa72eu, 0x4059u, {0xbc, 0x79, 0x5b, 0x5c, 0x98, 0x04, 0x0f, 0xad}
};

struct D3D12HeapProperties {
    uint32_t type;
    uint32_t cpu_page_property;
    uint32_t memory_pool_preference;
    uint32_t creation_node_mask;
    uint32_t visible_node_mask;
};

struct D3D12SampleDesc {
    uint32_t count;
    uint32_t quality;
};

struct D3D12ResourceDesc {
    uint32_t dimension;
    uint64_t alignment;
    uint64_t width;
    uint32_t height;
    uint16_t depth_or_array_size;
    uint16_t mip_levels;
    uint32_t format;
    D3D12SampleDesc sample_desc;
    uint32_t layout;
    uint32_t flags;
};

struct IUnknownVtblMin {
    HRESULT(__stdcall* QueryInterface)(void*, const D3D12Guid*, void**);
    ULONG(__stdcall* AddRef)(void*);
    ULONG(__stdcall* Release)(void*);
};

struct IComObjMin {
    const IUnknownVtblMin* vtbl;
};

using FnD3D12CreateDevice = HRESULT(__stdcall*)(
    void* adapter,
    uint32_t min_feature_level,
    const D3D12Guid* riid,
    void** out_device
);

using FnCreateCommittedResource = HRESULT(__stdcall*)(
    void* device,
    const D3D12HeapProperties* heap_props,
    uint32_t heap_flags,
    const D3D12ResourceDesc* desc,
    uint32_t initial_state,
    const void* clear_value,
    const D3D12Guid* riid,
    void** out_resource
);

using FnCreateSharedHandle = HRESULT(__stdcall*)(
    void* device,
    void* object,
    const SECURITY_ATTRIBUTES* attrs,
    DWORD access,
    LPCWSTR name,
    HANDLE* out_handle
);

struct WinD3D12SharedTextureSlot {
    HMODULE d3d12_mod;
    IComObjMin* device;
    IComObjMin* resource;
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
    HMODULE mod = LoadLibraryW(L"d3d12.dll");
    if (mod == nullptr) {
        return nullptr;
    }
    // Avoid cast-function-type warnings across MinGW/Clang via memcpy.
    FARPROC raw_create = GetProcAddress(mod, "D3D12CreateDevice");
    if (raw_create == nullptr) {
        FreeLibrary(mod);
        return nullptr;
    }
    FnD3D12CreateDevice create_device = nullptr;
    memcpy(&create_device, &raw_create, sizeof(create_device));

    void* dev_raw = nullptr;
    // D3D_FEATURE_LEVEL_11_0 = 0xb000
    if (FAILED(create_device(nullptr, 0xb000u, &kIidId3d12Device, &dev_raw)) || dev_raw == nullptr) {
        FreeLibrary(mod);
        return nullptr;
    }
    auto* device = static_cast<IComObjMin*>(dev_raw);
    auto* vtbl_ptrs = reinterpret_cast<const void* const*>(device->vtbl);

    // ID3D12Device vtable slot 27 = CreateCommittedResource, slot 30 = CreateSharedHandle.
    FnCreateCommittedResource create_res = nullptr;
    FnCreateSharedHandle create_shared = nullptr;
    memcpy(&create_res, &vtbl_ptrs[27], sizeof(create_res));
    memcpy(&create_shared, &vtbl_ptrs[30], sizeof(create_shared));

    D3D12HeapProperties heap_props;
    memset(&heap_props, 0, sizeof(heap_props));
    heap_props.type = 1u; // D3D12_HEAP_TYPE_DEFAULT
    heap_props.creation_node_mask = 1u;
    heap_props.visible_node_mask = 1u;

    D3D12ResourceDesc rdesc;
    memset(&rdesc, 0, sizeof(rdesc));
    rdesc.dimension = 3u; // D3D12_RESOURCE_DIMENSION_TEXTURE2D
    rdesc.width = width;
    rdesc.height = height;
    rdesc.depth_or_array_size = 1u;
    rdesc.mip_levels = 1u;
    rdesc.format = 28u; // DXGI_FORMAT_R8G8B8A8_UNORM
    rdesc.sample_desc.count = 1u;
    rdesc.layout = 0u; // D3D12_TEXTURE_LAYOUT_UNKNOWN
    // D3D12_RESOURCE_FLAG_ALLOW_RENDER_TARGET | D3D12_RESOURCE_FLAG_ALLOW_SIMULTANEOUS_ACCESS
    rdesc.flags = 0x1u | 0x20u;

    void* res_raw = nullptr;
    // D3D12_HEAP_FLAG_SHARED = 0x1, D3D12_RESOURCE_STATE_COMMON = 0x0
    if (FAILED(create_res(
            device,
            &heap_props,
            0x1u,
            &rdesc,
            0u,
            nullptr,
            &kIidId3d12Resource,
            &res_raw
        )) ||
        res_raw == nullptr) {
        device->vtbl->Release(device);
        FreeLibrary(mod);
        return nullptr;
    }
    auto* resource = static_cast<IComObjMin*>(res_raw);
    HANDLE nt_handle = nullptr;
    if (FAILED(create_shared(
            device,
            resource,
            nullptr,
            GENERIC_ALL,
            reinterpret_cast<LPCWSTR>(wide_nt_name),
            &nt_handle
        )) ||
        nt_handle == nullptr) {
        resource->vtbl->Release(resource);
        device->vtbl->Release(device);
        FreeLibrary(mod);
        return nullptr;
    }

    auto* slot = static_cast<WinD3D12SharedTextureSlot*>(
        malloc(sizeof(WinD3D12SharedTextureSlot))
    );
    if (slot == nullptr) {
        CloseHandle(nt_handle);
        resource->vtbl->Release(resource);
        device->vtbl->Release(device);
        FreeLibrary(mod);
        return nullptr;
    }
    slot->d3d12_mod = mod;
    slot->device = device;
    slot->resource = resource;
    slot->nt_handle = nt_handle;

    out_desc->nt_handle = reinterpret_cast<uint64_t>(nt_handle);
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
        slot->resource->vtbl->Release(slot->resource);
    }
    if (slot->device != nullptr) {
        slot->device->vtbl->Release(slot->device);
    }
    if (slot->d3d12_mod != nullptr) {
        FreeLibrary(slot->d3d12_mod);
    }
    free(slot);
}

#endif // _WIN32
