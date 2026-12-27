//! Process-local adapter identity for the native renderer. Never persist LUIDs.
use ash::vk;
use std::num::NonZeroU64;
use windows::Win32::Graphics::Dxgi::*;

mod budget;
mod shared;
mod startup;
mod vulkan;
pub use budget::{BudgetMonitor, Headroom};
pub use shared::SharedRgba;
pub use startup::with_vulkan_startup;
pub use vulkan::render_instance;

/// Pin the OS loader only for a host-requested startup measurement. The
/// returned guard outlives instance creation. Driver discovery is still done
/// by wgpu, with the ordinary adapter policy and validation.
pub fn measure_vulkan_loader() -> Option<impl Drop> {
    use libloading::os::windows::{LOAD_LIBRARY_SEARCH_SYSTEM32, Library};
    // SAFETY: restrict the fixed loader name and dependencies to System32.
    unsafe { Library::load_with_flags("vulkan-1.dll", LOAD_LIBRARY_SEARCH_SYSTEM32) }.ok()
}

pub struct HardwareAdapter {
    pub vendor: u32,
    pub device: u32,
    pub integrated: bool,
    pub luid: NonZeroU64,
}

fn identity(id: windows::Win32::Foundation::LUID) -> Option<NonZeroU64> {
    NonZeroU64::new((u64::from(id.HighPart as u32) << 32) | u64::from(id.LowPart))
}

// Fields drop in declaration order. Release the COM factory before its DLL.
struct CoreFactory {
    factory: windows::Win32::Graphics::DXCore::IDXCoreAdapterFactory,
    _library: libloading::os::windows::Library,
}

fn dxcore_factory() -> Option<CoreFactory> {
    use libloading::os::windows::{LOAD_LIBRARY_SEARCH_SYSTEM32, Library};
    use std::ffi::c_void;
    use windows::Win32::Graphics::DXCore::*;
    use windows::core::{GUID, HRESULT, Interface};
    type Create = unsafe extern "system" fn(*const GUID, *mut *mut c_void) -> HRESULT;

    // SAFETY: Only load the OS implementation. The signature is the SDK's
    // DXCoreCreateAdapterFactory ABI. All interfaces drop before the library.
    let library =
        unsafe { Library::load_with_flags("dxcore.dll", LOAD_LIBRARY_SEARCH_SYSTEM32) }.ok()?;
    let create = unsafe { library.get::<Create>(b"DXCoreCreateAdapterFactory\0") }.ok()?;
    let mut raw = std::ptr::null_mut();
    unsafe { create(&IDXCoreAdapterFactory::IID, &mut raw) }
        .ok()
        .ok()?;
    if raw.is_null() {
        return None;
    }
    Some(CoreFactory {
        factory: unsafe { IDXCoreAdapterFactory::from_raw(raw) },
        _library: library,
    })
}

/// Follow the same DXGI enumeration order as wgpu-hal without instantiating
/// D3D12 on every GPU. Older Windows releases can lack DXCore. Use the full
/// adapter path if we cannot classify a device before the first rank-zero
/// match. As in Iterator::min_by_key, later adapters cannot outrank it.
/// Some hybrid drivers enumerate additional aliases with no DXCore entry.
pub fn preferred_hardware(want_integrated: bool) -> Option<HardwareAdapter> {
    use windows::Win32::Graphics::DXCore::*;
    let core = dxcore_factory()?;
    let factory: IDXGIFactory1 = unsafe { CreateDXGIFactory1() }.ok()?;
    for index in 0.. {
        // SAFETY: Read-only OS queries against live interfaces. Both DXCore
        // properties below are one-byte bools. Never read a failed result.
        let adapter = match unsafe { factory.EnumAdapters1(index) } {
            Ok(adapter) => adapter,
            Err(e) if e.code() == DXGI_ERROR_NOT_FOUND => break,
            Err(_) => return None,
        };
        let desc = unsafe { adapter.GetDesc1() }.ok()?;
        if desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE.0 as u32 != 0 {
            continue;
        }
        if desc.Flags & DXGI_ADAPTER_FLAG_REMOTE.0 as u32 != 0 {
            return None;
        }
        let dx: IDXCoreAdapter =
            unsafe { core.factory.GetAdapterByLuid(&desc.AdapterLuid) }.ok()?;
        let flag = |key| {
            let mut value = 0u8;
            unsafe { dx.GetProperty(key, 1, std::ptr::from_mut(&mut value).cast()) }.ok()?;
            Some(value != 0)
        };
        if !flag(IsHardware)?
            || !unsafe { dx.IsAttributeSupported(&DXCORE_ADAPTER_ATTRIBUTE_D3D12_GRAPHICS) }
        {
            return None;
        }
        let integrated = flag(IsIntegrated)?;
        if integrated != want_integrated {
            continue;
        }
        return Some(HardwareAdapter {
            vendor: desc.VendorId,
            device: desc.DeviceId,
            integrated,
            luid: identity(desc.AdapterLuid)?,
        });
    }
    None
}

/// Query the actual wgpu adapter. Enumerating a second time by model or
/// ordinal can silently pair two different GPUs in a multi-adapter machine.
pub fn luid(adapter: &wgpu::Adapter) -> Option<NonZeroU64> {
    match adapter.get_info().backend {
        wgpu::Backend::Dx12 => {
            // SAFETY: The guard keeps wgpu's COM adapter alive throughout the
            // read-only GetDesc call. No handle is retained or released here.
            let dx = unsafe { adapter.as_hal::<wgpu::hal::api::Dx12>() }?;
            let id = unsafe { dx.as_raw().GetDesc() }.ok()?.AdapterLuid;
            identity(id)
        }
        wgpu::Backend::Vulkan => {
            // SAFETY: Both handles come from the same live HAL guard. The
            // driver writes only to the stack-owned properties chain. Use
            // the core query only when the instance and device support 1.1.
            let vk = unsafe { adapter.as_hal::<wgpu::hal::api::Vulkan>() }?;
            let instance = vk.shared_instance();
            let raw = instance.raw_instance();
            let physical = vk.raw_physical_device();
            if instance.instance_api_version() < vk::API_VERSION_1_1
                || unsafe { raw.get_physical_device_properties(physical) }.api_version
                    < vk::API_VERSION_1_1
            {
                return None;
            }
            let mut id = vk::PhysicalDeviceIDProperties::default();
            let mut properties = vk::PhysicalDeviceProperties2::default().push_next(&mut id);
            unsafe { raw.get_physical_device_properties2(physical, &mut properties) };
            // A linked adapter can share a LUID across multiple nodes. Only
            // accept the default node used by the single-node DX12 renderer.
            if id.device_luid_valid != vk::TRUE || id.device_node_mask != 1 {
                return None;
            }
            NonZeroU64::new(u64::from_le_bytes(id.device_luid))
        }
        _ => None,
    }
}
