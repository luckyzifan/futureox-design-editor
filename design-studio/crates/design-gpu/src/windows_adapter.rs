//! Windows adapter selection based on physical memory. The renderer never
//! uses shared system memory or the active GPU budget to rank discrete GPUs.
use std::{cmp::Reverse, ffi::OsStr};
use wgpu::{Adapter, Backend, Backends, DeviceType, Instance, hal::api};
use windows::Win32::{
    Foundation::LUID,
    Graphics::Dxgi::{CreateDXGIFactory1, IDXGIAdapter1, IDXGIFactory4},
};

pub(crate) struct Candidate {
    pub(crate) adapter: Adapter,
    pub(crate) dedicated_bytes: Option<u64>,
}

#[derive(Clone, Copy)]
enum Preference {
    Auto,
    Discrete,
    Integrated,
}

impl Preference {
    fn parse(value: Option<&OsStr>) -> Result<Self, String> {
        match value.map(OsStr::to_str) {
            None | Some(Some("auto")) => Ok(Self::Auto),
            Some(Some("discrete")) => Ok(Self::Discrete),
            Some(Some("integrated")) => Ok(Self::Integrated),
            _ => Err("CORE_GPU_PREFERENCE must be auto, integrated or discrete".into()),
        }
    }

    fn accepts(self, device: DeviceType) -> bool {
        matches!(
            (self, device),
            (Self::Auto | Self::Discrete, DeviceType::DiscreteGpu)
                | (Self::Auto | Self::Integrated, DeviceType::IntegratedGpu)
        )
    }
}

fn rank(
    device: DeviceType,
    bytes: Option<u64>,
    backend: Backend,
    specialize: bool,
) -> (bool, Reverse<u64>, bool) {
    // Some Windows integrated DX12 drivers create the device successfully
    // but reject specialized vector pipelines on the first real frame.
    let preferred_backend = if specialize && device == DeviceType::IntegratedGpu {
        Backend::Vulkan
    } else {
        Backend::Dx12
    };
    (
        device != DeviceType::DiscreteGpu,
        Reverse(bytes.unwrap_or_default()),
        backend != preferred_backend,
    )
}

pub(crate) async fn candidates(
    instance: &Instance,
    backends: Backends,
    specialize: bool,
) -> Result<Vec<Candidate>, String> {
    let preference = Preference::parse(std::env::var_os("CORE_GPU_PREFERENCE").as_deref())?;
    let mut ranked: Vec<_> = instance
        .enumerate_adapters(backends)
        .await
        .into_iter()
        .filter_map(|adapter| {
            let info = adapter.get_info();
            if !preference.accepts(info.device_type) {
                return None;
            }
            let dedicated_bytes = dedicated_video_memory(&adapter, info.backend);
            let priority = rank(info.device_type, dedicated_bytes, info.backend, specialize);
            Some((
                priority,
                Candidate {
                    adapter,
                    dedicated_bytes,
                },
            ))
        })
        .collect();
    ranked.sort_by_key(|(priority, _)| *priority);
    Ok(ranked.into_iter().map(|(_, candidate)| candidate).collect())
}

#[allow(unsafe_code)]
fn dedicated_video_memory(adapter: &Adapter, backend: Backend) -> Option<u64> {
    // SAFETY: Each HAL guard keeps its adapter alive. We only read driver
    // properties through handles owned by the guard or local DXGI interfaces.
    // Vulkan's LUID identifies the exact DXGI adapter even with duplicate GPUs.
    unsafe {
        match backend {
            Backend::Dx12 => {
                let handle = adapter.as_hal::<api::Dx12>()?;
                Some(handle.raw_adapter().GetDesc1().ok()?.DedicatedVideoMemory as u64)
            }
            Backend::Vulkan => {
                let handle = adapter.as_hal::<api::Vulkan>()?;
                let instance = handle.shared_instance();
                if instance.instance_api_version() < ash::vk::API_VERSION_1_1 {
                    return None;
                }
                let mut id = ash::vk::PhysicalDeviceIDProperties::default();
                instance.raw_instance().get_physical_device_properties2(
                    handle.raw_physical_device(),
                    &mut ash::vk::PhysicalDeviceProperties2::default().push_next(&mut id),
                );
                if id.device_luid_valid == ash::vk::FALSE {
                    return None;
                }
                let [a, b, c, d, e, f, g, h] = id.device_luid;
                let luid = LUID {
                    LowPart: u32::from_le_bytes([a, b, c, d]),
                    HighPart: i32::from_le_bytes([e, f, g, h]),
                };
                let factory = CreateDXGIFactory1::<IDXGIFactory4>().ok()?;
                let adapter = factory.EnumAdapterByLuid::<IDXGIAdapter1>(luid).ok()?;
                Some(adapter.GetDesc1().ok()?.DedicatedVideoMemory as u64)
            }
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dedicated_capacity_ranks_before_backend_and_integrated() {
        use Backend::{Dx12, Vulkan};
        use DeviceType::{DiscreteGpu, IntegratedGpu};
        const GIB: u64 = 1024 * 1024 * 1024;
        assert!(
            rank(DiscreteGpu, Some(8 * GIB), Vulkan, true)
                < rank(DiscreteGpu, Some(4 * GIB), Dx12, true)
        );
        assert!(
            rank(DiscreteGpu, Some(8 * GIB), Dx12, true)
                < rank(DiscreteGpu, Some(8 * GIB), Vulkan, true)
        );
        assert!(rank(DiscreteGpu, None, Vulkan, true) < rank(IntegratedGpu, Some(GIB), Dx12, true));
    }

    #[test]
    fn integrated_specialization_prefers_vulkan() {
        use Backend::{Dx12, Vulkan};
        let device = DeviceType::IntegratedGpu;
        assert!(rank(device, None, Vulkan, true) < rank(device, None, Dx12, true));
        assert!(rank(device, None, Dx12, false) < rank(device, None, Vulkan, false));
    }

    #[test]
    fn named_preference_does_not_admit_the_other_gpu_or_software() {
        use DeviceType::{Cpu, DiscreteGpu, IntegratedGpu, VirtualGpu};
        assert!(!Preference::Integrated.accepts(DiscreteGpu));
        assert!(!Preference::Discrete.accepts(IntegratedGpu));
        assert!(Preference::Auto.accepts(DiscreteGpu));
        assert!(Preference::Auto.accepts(IntegratedGpu));
        assert!(!Preference::Auto.accepts(Cpu));
        assert!(!Preference::Auto.accepts(VirtualGpu));
        assert!(Preference::parse(Some(OsStr::new("*"))).is_err());
    }
}
