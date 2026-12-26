//! Snapshot available headroom, in bytes. Do not add budgets across APIs,
//! heaps, or UMA segments that may account for the same physical memory.
use super::*;
use windows::Win32::Foundation::LUID;
use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};

#[derive(Default, Debug, Clone, Copy, PartialEq, Eq)]
pub struct Headroom {
    pub local: Option<u64>,
    pub staging: Option<u64>,
}

fn constrain(a: Option<u64>, b: Option<u64>) -> Option<u64> {
    match (a, b) {
        (Some(a), Some(b)) => Some(a.min(b)),
        _ => a.or(b),
    }
}

impl Headroom {
    fn combined(self, vk: Self, ram: Option<u64>, unified: bool) -> Self {
        let local = constrain(self.local, vk.local);
        let staging = constrain(constrain(self.staging, vk.staging), ram);
        if unified {
            let shared = constrain(local, staging);
            Self {
                local: shared,
                staging: shared,
            }
        } else {
            Self { local, staging }
        }
    }
}

pub struct BudgetMonitor {
    dxgi: Option<IDXGIAdapter3>,
    vulkan: bool,
    unified: bool,
}

impl BudgetMonitor {
    pub fn new(adapter: &wgpu::Adapter) -> Self {
        let info = adapter.get_info();
        let vulkan = info.backend == wgpu::Backend::Vulkan;
        let dxgi = if vulkan {
            luid(adapter).and_then(|id| {
                let id = LUID {
                    LowPart: id.get() as u32,
                    HighPart: (id.get() >> 32) as i32,
                };
                // SAFETY: bind to this physical device's Windows LUID. No
                // ordinal or vendor fallback when identity is unavailable.
                let factory: IDXGIFactory4 = unsafe { CreateDXGIFactory1() }.ok()?;
                unsafe { factory.EnumAdapterByLuid(id) }.ok()
            })
        } else {
            // SAFETY: clone the COM reference inside the live HAL guard.
            unsafe { adapter.as_hal::<wgpu::hal::api::Dx12>() }.map(|dx| dx.as_raw().clone())
        };
        Self {
            dxgi,
            vulkan,
            unified: info.device_type == wgpu::DeviceType::IntegratedGpu,
        }
    }

    pub fn sample(&self, device: &wgpu::Device) -> Headroom {
        let segment = |group| {
            let mut info = DXGI_QUERY_VIDEO_MEMORY_INFO::default();
            // SAFETY: single-node renderer. The driver fills a stack-owned struct.
            unsafe {
                self.dxgi
                    .as_ref()?
                    .QueryVideoMemoryInfo(0, group, &mut info)
            }
            .ok()?;
            Some(info.Budget.saturating_sub(info.CurrentUsage))
        };
        let dx = Headroom {
            local: segment(DXGI_MEMORY_SEGMENT_GROUP_LOCAL),
            staging: if self.unified {
                None
            } else {
                segment(DXGI_MEMORY_SEGMENT_GROUP_NON_LOCAL)
            },
        };
        let vk = if self.vulkan {
            vulkan_headroom(device).unwrap_or_default()
        } else {
            Headroom::default()
        };
        let mut mem = MEMORYSTATUSEX {
            dwLength: size_of::<MEMORYSTATUSEX>() as u32,
            ..Default::default()
        };
        // SAFETY: length matches the writable output structure.
        let ram = unsafe { GlobalMemoryStatusEx(&mut mem) }
            .ok()
            .map(|_| mem.ullAvailPhys.min(mem.ullAvailPageFile));
        dx.combined(vk, ram, self.unified)
    }
}

fn vulkan_headroom(device: &wgpu::Device) -> Option<Headroom> {
    // SAFETY: both handles belong to the same live HAL guard. Require the
    // enabled extension and core 1.1 query, and borrow the chain only here.
    let vk = unsafe { device.as_hal::<wgpu::hal::api::Vulkan>() }?;
    let instance = vk.shared_instance();
    if !vk
        .enabled_device_extensions()
        .contains(&ash::ext::memory_budget::NAME)
        || instance.instance_api_version() < vk::API_VERSION_1_1
    {
        return None;
    }
    let mut budget = vk::PhysicalDeviceMemoryBudgetPropertiesEXT::default();
    let mut props = vk::PhysicalDeviceMemoryProperties2::default().push_next(&mut budget);
    unsafe {
        instance
            .raw_instance()
            .get_physical_device_memory_properties2(vk.raw_physical_device(), &mut props)
    };
    let memory = props.memory_properties;
    let mut result = Headroom::default();
    // Multiple memory types commonly alias a heap. Use the largest eligible
    // heap per domain so a small BAR aperture cannot stand in for all VRAM.
    let mut sizes = [0; 2];
    for (i, heap) in memory.memory_heaps_as_slice().iter().enumerate() {
        let local = heap.flags.contains(vk::MemoryHeapFlags::DEVICE_LOCAL);
        let flag = if local {
            vk::MemoryPropertyFlags::DEVICE_LOCAL
        } else {
            vk::MemoryPropertyFlags::HOST_VISIBLE
        };
        if !memory
            .memory_types_as_slice()
            .iter()
            .any(|ty| ty.heap_index == i as u32 && ty.property_flags.contains(flag))
        {
            continue;
        }
        let largest = &mut sizes[usize::from(local)];
        if heap.size > *largest {
            *largest = heap.size;
            let bytes = Some(
                budget.heap_budget[i]
                    .min(heap.size)
                    .saturating_sub(budget.heap_usage[i]),
            );
            if local {
                result.local = bytes
            } else {
                result.staging = bytes
            }
        }
    }
    Some(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn overlapping_budgets_are_never_summed() {
        let dx = Headroom {
            local: Some(90),
            staging: Some(80),
        };
        let vk = Headroom {
            local: Some(40),
            staging: Some(95),
        };
        assert_eq!(
            dx.combined(vk, Some(65), false),
            Headroom {
                local: Some(40),
                staging: Some(65)
            }
        );
        assert_eq!(
            dx.combined(vk, Some(12), true),
            Headroom {
                local: Some(12),
                staging: Some(12)
            }
        );
        assert_eq!(dx.combined(Headroom::default(), None, false), dx);
        assert_eq!(dx.combined(vk, Some(0), true).local, Some(0));
    }
}
