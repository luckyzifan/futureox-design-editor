//! Select a native adapter before paying the per-device shader compilation cost.
use super::{
    NativeGpu, PipelineCacheFactory, native_surface_budget_bytes, parse_compile_budget,
    parse_gpu_preference, power_preference_for,
};
use wgpu::Backends;

// Start with smaller host-visible and device-local blocks. This changes
// allocator growth only, never the host's admission limit or texture format.
#[cfg(any(windows, test))]
pub(super) fn allocation_hints(
    api: wgpu::Backend,
    kind: wgpu::DeviceType,
    vendor: u32,
) -> wgpu::MemoryHints {
    match (api, kind, vendor) {
        (wgpu::Backend::Dx12, wgpu::DeviceType::DiscreteGpu, 0x10de)
        | (wgpu::Backend::Vulkan, wgpu::DeviceType::IntegratedGpu, _) => {
            wgpu::MemoryHints::MemoryUsage
        }
        _ => wgpu::MemoryHints::default(),
    }
}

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
        let cache_factory = cache_factory.map(super::pso_cache::Factory::Host);
        #[cfg(windows)]
        let cache_factory = cache_factory.or_else(|| {
            (_render_process
                && std::env::var_os("FUTUREOX_PIPELINE_CACHE_DIR")
                    .is_some_and(|path| std::path::Path::new(&path).is_absolute()))
            .then_some(super::pso_cache::Factory::Sidecar)
        });
        let create = |adapter: wgpu::Adapter| {
            let info = adapter.get_info();
            let compiler = if info.backend == wgpu::Backend::Dx12 {
                shader_compiler
            } else {
                None
            };
            #[cfg(windows)]
            let cache_factory = cache_factory.filter(|factory| {
                // A shorter compile journal did not offset the sidecar's
                // startup and tail costs on either Windows adapter.
                !matches!(factory, super::pso_cache::Factory::Sidecar)
                    || sidecar_cache_enabled(info.backend, || {
                        std::env::var("FUTUREOX_VULKAN_PIPELINE_CACHE").ok()
                    })
            });
            Self::from_adapter(
                adapter,
                surface_budget_bytes,
                compile_budget,
                cache_factory,
                compiler,
            )
        };

        #[cfg(windows)]
        let mut try_vulkan = prefer_vulkan(
            _render_process,
            backends,
            std::env::var_os("FUTUREOX_DX12_COMPILER").is_some(),
        );
        #[cfg(windows)]
        let pinned_vk = explicit_vulkan_hint(_render_process, backends, gpu_preference);
        #[cfg(windows)]
        if (try_vulkan || pinned_vk)
            && let Some(id) = lightweight_preference(gpu_preference)
        {
            // Parent protocol markers bracket only the first Intel device
            // open. End the interval before fallback or any document read.
            let _opening = (try_vulkan
                && id.vendor == 0x8086
                && gpu_preference == super::GpuPreference::Integrated
                && std::env::var("FUTUREOX_WINDOWS_STARTUP_GUARD").as_deref() == Ok("1"))
            .then(|| {
                eprintln!("FUTUREOX_INTEL_VK_OPEN");
                IntelOpening
            });
            let (instance, trace) = preferred_vulkan(&id);
            // No DX12 device, compiler or driver state on the successful path.
            if let Some(adapter) = matching_vulkan(&instance, &id).await {
                let request = trace.as_ref().map(|_| std::time::Instant::now());
                match create(adapter).await {
                    Ok(gpu) => {
                        if let (Some(trace), Some(request), Some(journal)) =
                            (trace, request, gpu.compile_journal.as_ref())
                        {
                            trace.finish(journal, request);
                        }
                        return Ok(gpu);
                    }
                    // An explicit request never switches APIs or retries a
                    // failing device. A missing match still uses full discovery.
                    Err(error) if pinned_vk => return Err(error),
                    Err(_) => {
                        eprintln!("Native Vulkan initialization failed, retrying DX12");
                        try_vulkan = false;
                    }
                }
            }
        }
        #[cfg(windows)]
        let timing = (_render_process && backends.contains(Backends::DX12) && tracing_enabled())
            .then(std::time::Instant::now);
        // A host compiler override pins DX12 first. Opening all Vulkan
        // ICDs as well can enter an unrelated driver under load. Keep the
        // original Vulkan fallback only if DX12 exposes no suitable adapter.
        #[cfg(windows)]
        let deferred_vk = _render_process && backends == Backends::PRIMARY && !try_vulkan;
        #[cfg(windows)]
        if deferred_vk {
            descriptor.backends = Backends::DX12;
        }
        let instance = wgpu::Instance::new(descriptor);
        #[cfg(windows)]
        let discovery = timing.map(|_| std::time::Instant::now());
        #[cfg(windows)]
        if backends.intersects(Backends::DX12 | Backends::VULKAN) {
            // Preserve the DXGI preference order. With explicit Vulkan a
            // power hint alone can select a driver below the required limits.
            for api in [Backends::DX12, Backends::VULKAN] {
                if !backends.contains(api) {
                    continue;
                }
                let fallback;
                let active = if deferred_vk && api == Backends::VULKAN {
                    let mut desc = wgpu::InstanceDescriptor::new_without_display_handle();
                    desc.backends = api;
                    fallback = wgpu::Instance::new(desc);
                    &fallback
                } else {
                    &instance
                };
                let selected = active
                    .enumerate_adapters(api)
                    .await
                    .into_iter()
                    .filter_map(|adapter| {
                        compatible_rank(
                            adapter.get_info().device_type,
                            gpu_preference,
                            &adapter.limits(),
                        )
                        .map(|rank| (rank, adapter))
                    })
                    .min_by_key(|(rank, _)| *rank);
                let Some((_, preferred)) = selected else {
                    continue;
                };
                if try_vulkan
                    && api == Backends::DX12
                    && let Some(vk) = matching_vulkan(&instance, &Hardware::from(&preferred)).await
                {
                    // Still inside the same initialization deadline, before
                    // uploading any document or submitting a frame.
                    match create(vk).await {
                        Ok(gpu) => return Ok(gpu),
                        Err(_) => eprintln!("Native Vulkan initialization failed, retrying DX12"),
                    }
                }
                let request = timing.map(|_| std::time::Instant::now());
                let gpu = create(preferred).await?;
                if api == Backends::DX12
                    && let (Some(start), Some(discovery), Some(request), Some(journal)) =
                        (timing, discovery, request, gpu.compile_journal.as_ref())
                {
                    journal.record("dx12_instance", discovery - start);
                    journal.record("dx12_enumerate", request - discovery);
                    journal.record("dx12_device_programs", request.elapsed());
                    journal.arm_first_submit(start, wgpu::Backend::Dx12);
                }
                return Ok(gpu);
            }
            return Err("No compatible native GPU adapter (software adapter rejected)".into());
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

#[cfg(any(windows, test))]
fn sidecar_cache_enabled(backend: wgpu::Backend, opt_in: impl FnOnce() -> Option<String>) -> bool {
    match backend {
        wgpu::Backend::Dx12 => true,
        wgpu::Backend::Vulkan => opt_in().as_deref() == Some("1"),
        _ => false,
    }
}

#[cfg(windows)]
fn tracing_enabled() -> bool {
    std::env::var("FUTUREOX_WINDOWS_STARTUP_TIMINGS").as_deref() == Ok("1")
        && std::env::var_os("FUTUREOX_PIPELINE_CACHE_DIR")
            .is_some_and(|p| std::path::Path::new(&p).is_absolute())
}

#[cfg(windows)]
struct Startup {
    start: std::time::Instant,
    instance: std::time::Instant,
    enumerate: std::time::Instant,
    loader: bool,
}

#[cfg(windows)]
impl Startup {
    fn finish(self, journal: &super::PipelineCompileJournal, request: std::time::Instant) {
        // These values include host work, not hardware timestamp queries.
        if self.loader {
            journal.record("vk_loader", self.instance - self.start);
        }
        journal.record("vk_instance", self.enumerate - self.instance);
        journal.record("vk_match", request - self.enumerate);
        journal.record("vk_device_programs", request.elapsed());
        journal.arm_first_submit(self.start, wgpu::Backend::Vulkan);
    }
}

#[cfg(windows)]
struct IntelOpening;

#[cfg(windows)]
impl Drop for IntelOpening {
    fn drop(&mut self) {
        eprintln!("FUTUREOX_INTEL_VK_CLOSED");
    }
}

#[cfg(windows)]
fn preferred_vulkan(id: &Hardware) -> (wgpu::Instance, Option<Startup>) {
    let tracing = tracing_enabled();
    let start = tracing.then(std::time::Instant::now);
    let loader =
        start.and_then(|_| futureox_design_native_accel::windows_adapter::measure_vulkan_loader());
    let instance = tracing.then(std::time::Instant::now);
    // Rank the DXGI adapter first. Discovery can now skip unrelated ICDs.
    // The hint is gone before matching or retrying the full backend set.
    let vk = futureox_design_native_accel::windows_adapter::render_instance(
        id.vendor,
        id.kind == wgpu::DeviceType::IntegratedGpu,
    );
    let trace = start.zip(instance).map(|(start, instance)| Startup {
        start,
        instance,
        enumerate: std::time::Instant::now(),
        loader: loader.is_some(),
    });
    (vk, trace)
}

#[cfg(windows)]
fn lightweight_preference(preference: super::GpuPreference) -> Option<Hardware> {
    let integrated = preference == super::GpuPreference::Integrated;
    let a = futureox_design_native_accel::windows_adapter::preferred_hardware(integrated)?;
    let id = Hardware {
        vendor: a.vendor,
        device: a.device,
        kind: if a.integrated {
            wgpu::DeviceType::IntegratedGpu
        } else {
            wgpu::DeviceType::DiscreteGpu
        },
        bus: String::new(),
        luid: Some(a.luid),
    };
    is_first_choice(&id, preference).then_some(id)
}

#[cfg(any(windows, test))]
fn is_first_choice(id: &Hardware, preference: super::GpuPreference) -> bool {
    id.eligible() && id.luid.is_some() && super::adapter_rank_for(id.kind, preference) == Some(0)
}

#[cfg(windows)]
async fn matching_vulkan(instance: &wgpu::Instance, id: &Hardware) -> Option<wgpu::Adapter> {
    if !id.eligible() {
        return None;
    }
    let mut vk = instance.enumerate_adapters(Backends::VULKAN).await;
    let index = matching_device(id, vk.iter().map(Hardware::from))?;
    let adapter = vk.swap_remove(index);
    let limits = adapter.limits();
    super::native_required_limits(&limits)
        .check_limits(&limits)
        .then_some(adapter)
}

#[cfg(any(windows, test))]
fn compatible_rank(
    kind: wgpu::DeviceType,
    preference: super::GpuPreference,
    limits: &wgpu::Limits,
) -> Option<u8> {
    let rank = super::adapter_rank_for(kind, preference)?;
    super::native_required_limits(limits)
        .check_limits(limits)
        .then_some(rank)
}

#[cfg(any(windows, test))]
fn explicit_vulkan_hint(
    render_process: bool,
    backends: Backends,
    preference: super::GpuPreference,
) -> bool {
    render_process && backends == Backends::VULKAN && preference != super::GpuPreference::Auto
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
    luid: Option<std::num::NonZeroU64>,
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
            luid: futureox_design_native_accel::windows_adapter::luid(adapter),
        }
    }
}

#[cfg(any(windows, test))]
impl Hardware {
    fn eligible(&self) -> bool {
        self.vendor != 0
            && self.device != 0
            && (!self.bus.is_empty() || self.luid.is_some())
            && matches!(
                self.kind,
                wgpu::DeviceType::DiscreteGpu | wgpu::DeviceType::IntegratedGpu
            )
    }

    fn same_device(&self, other: &Self) -> bool {
        if self.vendor != other.vendor || self.device != other.device || self.kind != other.kind {
            return false;
        }
        // Intel Vulkan drivers can omit PCI addresses. Require at least one
        // common identifier and reject disagreements even on identical models.
        let pci = !self.bus.is_empty() && !other.bus.is_empty();
        let luid = self.luid.zip(other.luid);
        (pci || luid.is_some())
            && (!pci || self.bus == other.bus)
            && luid.is_none_or(|(a, b)| a == b)
    }
}

// DXGI can enumerate the same function more than once. Only consider the
// already-ranked device, and require a unique Vulkan counterpart.
#[cfg(any(windows, test))]
fn matching_device(
    preferred: &Hardware,
    candidates: impl Iterator<Item = Hardware>,
) -> Option<usize> {
    let mut matches = candidates
        .enumerate()
        .filter(|(_, other)| preferred.same_device(other));
    let (index, _) = matches.next()?;
    matches.next().is_none().then_some(index)
}

#[cfg(test)]
mod tests {
    use super::*;
    use wgpu::DeviceType;

    #[test]
    fn compact_heap_growth_is_limited_to_measured_adapter_classes() {
        use DeviceType::{Cpu, DiscreteGpu, IntegratedGpu, Other};
        use wgpu::Backend::{Dx12, Metal, Vulkan};
        for (backend, kind, vendor) in
            [(Dx12, DiscreteGpu, 0x10de), (Vulkan, IntegratedGpu, 0x8086)]
        {
            assert!(matches!(
                allocation_hints(backend, kind, vendor),
                wgpu::MemoryHints::MemoryUsage
            ));
        }
        for (backend, kind, vendor) in [
            (Vulkan, DiscreteGpu, 0x10de),
            (Metal, IntegratedGpu, 0x8086),
            (Dx12, Cpu, 0),
            (Dx12, Other, 0),
            (Dx12, DiscreteGpu, 0x1002),
            (Dx12, IntegratedGpu, 0x8086),
        ] {
            assert!(matches!(
                allocation_hints(backend, kind, vendor),
                wgpu::MemoryHints::Performance
            ));
        }
    }

    #[test]
    fn only_explicit_host_opt_in_persists_windows_vulkan_pipelines() {
        use wgpu::Backend::{Dx12, Metal, Vulkan};
        for value in [None, Some(""), Some("0"), Some("true"), Some("1 ")] {
            assert!(!sidecar_cache_enabled(Vulkan, || value.map(String::from)));
        }
        assert!(sidecar_cache_enabled(Vulkan, || Some("1".into())));
        assert!(sidecar_cache_enabled(Dx12, || unreachable!()));
        assert!(!sidecar_cache_enabled(Metal, || Some("1".into())));
    }

    #[test]
    fn windows_adapter_capability_and_preference_matrix() {
        use super::super::GpuPreference::*;
        use DeviceType::*;
        let limits = wgpu::Limits::default();
        let mut old = limits.clone();
        old.max_texture_dimension_2d /= 2;
        let mut small = limits.clone();
        small.max_buffer_size /= 2;
        let mut large = limits.clone();
        large.max_texture_dimension_2d *= 2;
        for preference in [Auto, Integrated, Discrete] {
            let select = |adapters: &[(DeviceType, &wgpu::Limits)]| {
                adapters
                    .iter()
                    .enumerate()
                    .filter_map(|(i, (kind, limits))| {
                        compatible_rank(*kind, preference, limits).map(|rank| (rank, i))
                    })
                    .min_by_key(|pair| pair.0)
                    .map(|pair| pair.1)
            };
            let d = (DiscreteGpu, &large);
            let i = (IntegratedGpu, &limits);
            let v = (VirtualGpu, &limits);
            let cpu = (Cpu, &limits);
            assert_eq!(
                select(&[cpu, v, i, d]),
                Some(if preference == Integrated { 2 } else { 3 })
            );
            assert_eq!(
                select(&[d, i, v, cpu]),
                Some(usize::from(preference == Integrated))
            );
            assert_eq!(select(&[cpu, (DiscreteGpu, &old), i]), Some(2));
            assert_eq!(select(&[(IntegratedGpu, &small), d, d]), Some(1));
            assert_eq!(
                select(&[cpu, (IntegratedGpu, &small), (DiscreteGpu, &old)]),
                None
            );
            assert_eq!(select(&[]), None);
        }
    }

    #[test]
    fn windows_same_model_and_cross_vendor_matrix() {
        for (vendor, device, kind) in [
            (0x8086, 0x46a6, DeviceType::IntegratedGpu),
            (0x10de, 0x24a0, DeviceType::DiscreteGpu),
            (0x1002, 0x744c, DeviceType::DiscreteGpu),
            (0x1002, 0x164e, DeviceType::IntegratedGpu),
            (0x8086, 0x56a0, DeviceType::DiscreteGpu),
            (0x5143, 0x1234, DeviceType::IntegratedGpu),
        ] {
            let dx = Hardware {
                vendor,
                device,
                kind,
                luid: std::num::NonZeroU64::new(9),
                ..gpu()
            };
            let vk = Hardware {
                bus: String::new(),
                ..dx.clone()
            };
            let twin = Hardware {
                luid: std::num::NonZeroU64::new(10),
                ..vk.clone()
            };
            let other = Hardware {
                vendor: vendor ^ 1,
                ..vk.clone()
            };
            assert_eq!(
                matching_device(&dx, [twin.clone(), other.clone(), vk.clone()].into_iter()),
                Some(2)
            );
            assert_eq!(matching_device(&dx, [other, twin].into_iter()), None);
            assert_eq!(matching_device(&dx, [vk.clone(), vk].into_iter()), None);
        }
    }

    fn gpu() -> Hardware {
        Hardware {
            vendor: 1,
            device: 2,
            kind: DeviceType::DiscreteGpu,
            bus: "0000:01:00.0".into(),
            luid: None,
        }
    }

    #[test]
    fn lightweight_selection_requires_unambiguous_first_choice() {
        use super::super::GpuPreference::*;
        let d = Hardware {
            luid: std::num::NonZeroU64::new(4),
            ..gpu()
        };
        let i = Hardware {
            kind: DeviceType::IntegratedGpu,
            luid: std::num::NonZeroU64::new(7),
            ..gpu()
        };
        assert!(is_first_choice(&d, Auto));
        assert!(is_first_choice(&i, Integrated));
        assert!(!is_first_choice(&gpu(), Discrete));
        assert!(!is_first_choice(&d, Integrated));
        assert!(!is_first_choice(&i, Discrete));
    }

    #[test]
    fn only_explicit_host_preferences_can_narrow_vulkan_discovery() {
        use super::super::GpuPreference::*;
        for p in [Discrete, Integrated] {
            assert!(explicit_vulkan_hint(true, Backends::VULKAN, p));
            assert!(!explicit_vulkan_hint(false, Backends::VULKAN, p));
            for api in [Backends::DX12, Backends::PRIMARY, Backends::empty()] {
                assert!(!explicit_vulkan_hint(true, api, p));
            }
        }
        assert!(!explicit_vulkan_hint(true, Backends::VULKAN, Auto));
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
    fn require_physical_adapter_with_known_identity() {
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
    fn integrated_vulkan_without_pci_needs_unique_consistent_luid() {
        let dx = Hardware {
            kind: DeviceType::IntegratedGpu,
            luid: std::num::NonZeroU64::new(0x1_0000_0001),
            ..gpu()
        };
        let vk = Hardware {
            bus: String::new(),
            ..dx.clone()
        };
        let wrong = std::num::NonZeroU64::new(1);
        assert!(vk.eligible());
        assert_eq!(matching_device(&dx, [vk.clone()].into_iter()), Some(0));
        assert_eq!(matching_device(&vk, [dx.clone()].into_iter()), Some(0));
        for other in [
            Hardware {
                luid: None,
                ..vk.clone()
            },
            Hardware {
                luid: wrong,
                ..vk.clone()
            },
            Hardware {
                luid: wrong,
                ..dx.clone()
            },
            Hardware {
                bus: "0000:02:00.0".into(),
                ..vk.clone()
            },
            Hardware {
                kind: DeviceType::DiscreteGpu,
                ..vk.clone()
            },
            Hardware {
                vendor: 3,
                ..vk.clone()
            },
            Hardware {
                device: 4,
                ..vk.clone()
            },
        ] {
            assert!(!dx.same_device(&other));
        }
        assert_eq!(matching_device(&dx, [vk.clone(), vk].into_iter()), None);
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
