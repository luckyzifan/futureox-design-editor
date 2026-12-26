//! Process-local adapter identity for the native renderer. Never persist LUIDs.
use ash::vk;
use std::num::NonZeroU64;

/// Query the actual wgpu adapter. Enumerating a second time by model or
/// ordinal can silently pair two different GPUs in a multi-adapter machine.
pub fn luid(adapter: &wgpu::Adapter) -> Option<NonZeroU64> {
    match adapter.get_info().backend {
        wgpu::Backend::Dx12 => {
            // SAFETY: The guard keeps wgpu's COM adapter alive throughout the
            // read-only GetDesc call. No handle is retained or released here.
            let dx = unsafe { adapter.as_hal::<wgpu::hal::api::Dx12>() }?;
            let id = unsafe { dx.as_raw().GetDesc() }.ok()?.AdapterLuid;
            NonZeroU64::new((u64::from(id.HighPart as u32) << 32) | u64::from(id.LowPart))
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
