//! Select a native adapter before paying the per-device shader compilation cost.
use super::{
    NativeGpu, PipelineCacheFactory, native_surface_budget_bytes, parse_compile_budget,
    parse_gpu_preference, power_preference_for,
};
use wgpu::Backends;

impl NativeGpu {
    pub async fn new(backends: Backends) -> Result<Self, String> {
        Self::new_with_pipeline_cache(backends, None).await
    }

    pub async fn new_with_pipeline_cache(
        backends: Backends,
        cache_factory: Option<PipelineCacheFactory>,
    ) -> Result<Self, String> {
        // Library and native-addon clients may require DXGI surface interop.
        Self::initialize(backends, cache_factory, false).await
    }

    pub(crate) async fn new_for_render_process(backends: Backends) -> Result<Self, String> {
        Self::initialize(backends, None, true).await
    }

    async fn initialize(
        backends: Backends,
        cache_factory: Option<PipelineCacheFactory>,
        _render_process: bool,
    ) -> Result<Self, String> {
        let gpu_preference =
            parse_gpu_preference(std::env::var("CORE_GPU_PREFERENCE").ok().as_deref())?;
        let surface_budget_bytes = native_surface_budget_bytes(
            std::env::var("CORE_GPU_WORKING_BUDGET_MIB").ok().as_deref(),
        )?;
        let compile_budget = parse_compile_budget(
            std::env::var("FUTUREOX_GPU_COMPILE_BUDGET_MS")
                .ok()
                .as_deref(),
        )?;
        let mut descriptor = wgpu::InstanceDescriptor::new_without_display_handle();
        descriptor.backends = backends;
        #[cfg(windows)]
        let shader_compiler = {
            let (compiler, label) = super::dx12_compiler::compiler_from_env();
            descriptor.backend_options.dx12.shader_compiler = compiler;
            Some(label)
        };
        #[cfg(not(windows))]
        let shader_compiler: Option<&'static str> = None;
        let instance = wgpu::Instance::new(descriptor);
        let create = |adapter: wgpu::Adapter| {
            let compiler = if adapter.get_info().backend == wgpu::Backend::Dx12 {
                shader_compiler
            } else {
                None
            };
            Self::from_adapter(
                adapter,
                surface_budget_bytes,
                compile_budget,
                cache_factory,
                compiler,
            )
        };

        #[cfg(windows)]
        if backends.contains(Backends::DX12) {
            let selected = instance
                .enumerate_adapters(Backends::DX12)
                .await
                .into_iter()
                .filter_map(|adapter| {
                    super::adapter_rank_for(adapter.get_info().device_type, gpu_preference)
                        .map(|rank| (rank, adapter))
                })
                .min_by_key(|(rank, _)| *rank);
            if let Some((_, preferred)) = selected {
                // The byte-stream renderer has no DXGI surface affinity. Vulkan
                // avoids FXC expanding the exact arithmetic in each material.
                if prefer_vulkan(
                    _render_process,
                    backends,
                    std::env::var_os("FUTUREOX_DX12_COMPILER").is_some(),
                ) && let Some(vk) = matching_vulkan(&instance, &preferred).await
                {
                    // Still inside the same initialization deadline, before
                    // uploading any document or submitting a frame.
                    match create(vk).await {
                        Ok(gpu) => return Ok(gpu),
                        Err(_) => eprintln!("Native Vulkan initialization failed, retrying DX12"),
                    }
                }
                return create(preferred).await;
            }
        }
        let adapter = instance
            .request_adapter(&wgpu::RequestAdapterOptions {
                power_preference: power_preference_for(gpu_preference),
                force_fallback_adapter: false,
                compatible_surface: None,
                ..Default::default()
            })
            .await
            .map_err(|e| format!("No native GPU adapter: {e}"))?;
        create(adapter).await
    }
}

#[cfg(windows)]
async fn matching_vulkan(
    instance: &wgpu::Instance,
    preferred: &wgpu::Adapter,
) -> Option<wgpu::Adapter> {
    let id = Hardware::from(preferred);
    if !id.eligible() {
        return None;
    }
    let mut vk = instance.enumerate_adapters(Backends::VULKAN).await;
    let index = matching_device(&id, vk.iter().map(Hardware::from))?;
    Some(vk.swap_remove(index))
}

#[cfg(any(windows, test))]
fn prefer_vulkan(render_process: bool, backends: Backends, compiler_override: bool) -> bool {
    render_process && backends == Backends::PRIMARY && !compiler_override
}

#[cfg(any(windows, test))]
#[derive(Clone, Debug, Eq, PartialEq)]
struct Hardware {
    vendor: u32,
    device: u32,
    kind: wgpu::DeviceType,
    bus: String,
}

#[cfg(windows)]
impl From<&wgpu::Adapter> for Hardware {
    fn from(adapter: &wgpu::Adapter) -> Self {
        let info = adapter.get_info();
        Self {
            vendor: info.vendor,
            device: info.device,
            kind: info.device_type,
            bus: info.device_pci_bus_id,
        }
    }
}

#[cfg(any(windows, test))]
impl Hardware {
    fn eligible(&self) -> bool {
        self.vendor != 0
            && self.device != 0
            && !self.bus.is_empty()
            && matches!(
                self.kind,
                wgpu::DeviceType::DiscreteGpu | wgpu::DeviceType::IntegratedGpu
            )
    }
}

// DXGI can enumerate the same PCI function more than once. Match the
// already-ranked device to exactly one Vulkan adapter at that address.
#[cfg(any(windows, test))]
fn matching_device(
    preferred: &Hardware,
    candidates: impl Iterator<Item = Hardware>,
) -> Option<usize> {
    let mut matches = candidates
        .enumerate()
        .filter(|(_, other)| other == preferred);
    let (index, _) = matches.next()?;
    matches.next().is_none().then_some(index)
}

#[cfg(test)]
mod tests {
    use super::*;
    use wgpu::DeviceType;

    fn gpu() -> Hardware {
        Hardware {
            vendor: 1,
            device: 2,
            kind: DeviceType::DiscreteGpu,
            bus: "0000:01:00.0".into(),
        }
    }

    #[test]
    fn only_unpinned_auto_render_processes_can_change_api() {
        assert!(prefer_vulkan(true, Backends::PRIMARY, false));
        assert!(!prefer_vulkan(false, Backends::PRIMARY, false));
        assert!(!prefer_vulkan(true, Backends::PRIMARY, true));
        for backend in [Backends::DX12, Backends::VULKAN, Backends::empty()] {
            assert!(!prefer_vulkan(true, backend, false));
        }
    }

    #[test]
    fn require_physical_adapter_with_known_pci_identity() {
        assert!(gpu().eligible());
        assert!(
            Hardware {
                kind: DeviceType::IntegratedGpu,
                ..gpu()
            }
            .eligible()
        );
        for adapter in [
            Hardware { vendor: 0, ..gpu() },
            Hardware { device: 0, ..gpu() },
            Hardware {
                bus: String::new(),
                ..gpu()
            },
            Hardware {
                kind: DeviceType::VirtualGpu,
                ..gpu()
            },
            Hardware {
                kind: DeviceType::Cpu,
                ..gpu()
            },
            Hardware {
                kind: DeviceType::Other,
                ..gpu()
            },
        ] {
            assert!(!adapter.eligible());
        }
    }

    #[test]
    fn preserve_host_choice_across_hybrid_and_same_model_gpus() {
        let other = [
            Hardware { vendor: 3, ..gpu() },
            Hardware { device: 4, ..gpu() },
            Hardware {
                kind: DeviceType::IntegratedGpu,
                ..gpu()
            },
            Hardware {
                bus: "0000:02:00.0".into(),
                ..gpu()
            },
            Hardware {
                bus: String::new(),
                ..gpu()
            },
        ];
        assert_eq!(matching_device(&gpu(), other.iter().cloned()), None);
        assert_eq!(
            matching_device(&gpu(), other.into_iter().chain([gpu()])),
            Some(5)
        );
        assert_eq!(matching_device(&gpu(), [gpu(), gpu()].into_iter()), None);
        assert_eq!(matching_device(&gpu(), std::iter::empty()), None);
    }
}
