//! Bounded, content-free binary `wgpu::PipelineCache` disk persistence.
//!
//! Keeps `design-gpu` strictly `#![forbid(unsafe_code)]`: the trusted host
//! (e.g. `design-desktop-napi`) supplies a validated [`PipelineCacheFactory`]
//! that wraps `unsafe { device.create_pipeline_cache(...) }` behind an explicit
//! `Features::PIPELINE_CACHE` check and `fallback: true`, while this module
//! manages SHA-256 keying, bounded disk reads, and atomic writes via
//! [`PipelineBinaryDiskCache`].

use crate::zero_copy_surface::PipelineBinaryDiskCache;
#[cfg(windows)]
use futureox_design_native_accel::windows_pipeline::Fragment;
use std::path::Path;

#[cfg(windows)]
#[path = "dx12_preview.rs"]
mod dx12_preview;

/// Host-supplied audited constructor for `wgpu::PipelineCache`.
pub type PipelineCacheFactory =
    fn(&wgpu::Device, &wgpu::AdapterInfo, Option<&[u8]>) -> Option<wgpu::PipelineCache>;

#[cfg(all(windows, test))]
#[tokio::test]
#[ignore = "real Windows DX12 adapter and a private host cache directory"]
async fn dx12_four_target_stages_use_distinct_artifacts() {
    let gpu = super::NativeGpu::new_for_render_process(wgpu::Backends::DX12)
        .await
        .unwrap();
    let cache = gpu.dx12_artifacts.as_ref().expect("DX12 cache required");
    let mut u = [0.0; 256];
    let slot = gpu.paint_slot(0, &u);
    for target in [
        super::windows_program::PaintTarget::Byte,
        super::windows_program::PaintTarget::Planes,
    ] {
        let (_, pixel) = gpu.paint_stages(target, 0, slot).unwrap();
        assert!(pixel.is_some());
    }
    assert!(cache.quad.get().is_some());
    assert!(gpu.area_stages(true, None).unwrap().1.is_some());
    gpu.byte_planes_pipeline(&mut u).unwrap();
    gpu.area_planes_pipeline(None).unwrap();
    gpu.check_errors().unwrap();
}

#[cfg(windows)]
pub(super) struct Dx12Artifacts {
    compiler: futureox_design_native_accel::windows_pipeline::Dx12Fragments,
    disk: PipelineBinaryDiskCache,
    preview: std::sync::OnceLock<(
        futureox_design_native_accel::windows_pipeline::Q12Pipeline,
        bool,
    )>,
    quad: std::sync::OnceLock<wgpu::ShaderModule>,
}

#[cfg(windows)]
impl Dx12Artifacts {
    pub(super) fn open(
        factory: Option<Factory>,
        info: &wgpu::AdapterInfo,
        compiler: Option<&str>,
        features: wgpu::Features,
    ) -> Option<Self> {
        if !matches!(factory, Some(Factory::Sidecar))
            || !features.contains(wgpu::Features::PASSTHROUGH_SHADERS)
        {
            return None;
        }
        let dir = std::env::var_os("FUTUREOX_PIPELINE_CACHE_DIR")?;
        if !Path::new(&dir).is_absolute() {
            return None;
        }
        let compiler =
            futureox_design_native_accel::windows_pipeline::Dx12Fragments::new(info, compiler)?;
        Some(Self {
            compiler,
            preview: Default::default(),
            disk: PipelineBinaryDiskCache::new(dir),
            quad: Default::default(),
        })
    }

    // The pixel module already contains all validated material code. Let
    // wgpu parse only the identical, binding-free fullscreen triangle once
    // per device. Any change in the built-in shader keeps the full WGSL path.
    pub(super) fn quad(&self, device: &wgpu::Device, source: &str) -> Option<wgpu::ShaderModule> {
        const QUAD: &str = "@vertex fn quad(@builtin(vertex_index) i:u32)->@builtin(position) vec4<f32>{let x=f32((i<<1u)&2u);let y=f32(i&2u);return vec4<f32>(x*2.-1.,1.-y*2.,0.,1.);}";
        if !source.lines().any(|line| line.trim() == QUAD) {
            return None;
        }
        Some(
            self.quad
                .get_or_init(|| {
                    device.create_shader_module(wgpu::ShaderModuleDescriptor {
                        label: Some("DX12 compositor triangle"),
                        source: wgpu::ShaderSource::Wgsl(QUAD.into()),
                    })
                })
                .clone(),
        )
    }

    pub(super) fn fragment(
        &self,
        device: &wgpu::Device,
        source: &str,
        mode: usize,
        planes: bool,
    ) -> Option<wgpu::ShaderModule> {
        let mode = mode.try_into().ok()?;
        let stage = if planes {
            Fragment::Planes(mode)
        } else {
            Fragment::Paint(mode)
        };
        self.get(device, source, stage).0
    }

    fn get(
        &self,
        device: &wgpu::Device,
        source: &str,
        stage: Fragment,
    ) -> (Option<wgpu::ShaderModule>, bool) {
        // Disk presence is a scheduling hint only. The compiler still validates
        // every blob and can rebuild it. Never probe or read the cache twice.
        let mut disk_entry = false;
        let module = self.compiler.fragment(
            device,
            source,
            stage,
            |key| {
                let bytes = self.disk.load(key).ok().flatten();
                disk_entry = bytes.is_some();
                bytes
            },
            |key, data| {
                let _ = self.disk.store(key, data);
            },
        );
        (module, disk_entry)
    }
}

impl super::NativeGpu {
    pub(super) fn area_stages(
        &self,
        _planes: bool,
        _kind: Option<super::area_variants::Kind>,
    ) -> Result<(wgpu::ShaderModule, Option<wgpu::ShaderModule>), String> {
        #[cfg(windows)]
        if let Some(area) = &self.byte_masks.source {
            let stage = if _planes {
                Fragment::AreaPlanes
            } else {
                Fragment::Area
            };
            let source = _kind
                .map(|kind| super::area_variants::narrow(area, kind))
                .transpose()?;
            if let Some(cache) = &self.dx12_artifacts
                && let Some(pixel) = cache
                    .get(&self.device, source.as_deref().unwrap_or(area), stage)
                    .0
            {
                return Ok((self.area_module.0.clone(), Some(pixel)));
            }
            // A host without a disk cache gets the same bounded variants
            // through the ordinary wgpu compiler and validation path.
            if let Some(source) = source {
                let module = self
                    .device
                    .create_shader_module(wgpu::ShaderModuleDescriptor {
                        label: Some("Windows byte coverage"),
                        source: wgpu::ShaderSource::Wgsl(source.into()),
                    });
                return Ok((module, None));
            }
        }
        Ok((self.area_module.0.clone(), None))
    }

    pub(super) fn filter_fragment(&self) -> (Option<wgpu::ShaderModule>, bool) {
        #[cfg(windows)]
        if let (Some(cache), super::filter_programs::Filter::Source(source)) =
            (&self.dx12_artifacts, &self.float_filter_module)
        {
            return cache.get(&self.device, source, Fragment::Filter);
        }
        (None, false)
    }
}

#[derive(Clone, Copy)]
pub(super) enum Factory {
    Host(PipelineCacheFactory),
    #[cfg(windows)]
    Sidecar,
}

pub(crate) struct NativePipelineCache {
    cache: wgpu::PipelineCache,
    disk: PipelineBinaryDiskCache,
    key: String,
    #[cfg(windows)]
    sidecar: bool,
    #[cfg(windows)]
    original: Option<[u8; 32]>,
}

impl NativePipelineCache {
    pub(crate) fn open(
        dir: &Path,
        info: &wgpu::AdapterInfo,
        shader_compiler: Option<&str>,
        shader_sources: &[&str],
        device: &wgpu::Device,
        factory: Factory,
    ) -> Option<Self> {
        if !device.features().contains(wgpu::Features::PIPELINE_CACHE) {
            return None;
        }
        let disk = PipelineBinaryDiskCache::new(dir);
        let key = compute_pso_key(info, shader_compiler, shader_sources);
        #[cfg(windows)]
        if matches!(factory, Factory::Sidecar) {
            if info.backend != wgpu::Backend::Vulkan {
                return None;
            }
            let key = PipelineBinaryDiskCache::compute_key("win-vk-v1", "wgpu30", key.as_bytes());
            let initial = disk.load(&key).ok().flatten();
            let (cache, original) = futureox_design_native_accel::windows_pipeline::vulkan_cache(
                device,
                &key,
                initial.as_deref(),
            )?;
            return Some(Self {
                cache,
                disk,
                key,
                sidecar: true,
                original,
            });
        }
        let initial = disk.load(&key).ok().flatten();
        let cache = match factory {
            Factory::Host(create) => create(device, info, initial.as_deref())?,
            #[cfg(windows)]
            Factory::Sidecar => return None,
        };
        Some(Self {
            cache,
            disk,
            key,
            #[cfg(windows)]
            sidecar: false,
            #[cfg(windows)]
            original: None,
        })
    }

    pub(crate) fn handle(&self) -> &wgpu::PipelineCache {
        &self.cache
    }

    pub(crate) fn flush(&self) {
        #[cfg(windows)]
        if self.sidecar {
            if let Some(blob) = futureox_design_native_accel::windows_pipeline::changed_vulkan_cache(
                &self.cache,
                &self.key,
                self.original,
            ) {
                let _ = self.disk.store(&self.key, &blob);
            }
            return;
        }
        if let Some(blob) = self.cache.get_data()
            && !blob.is_empty()
        {
            let _ = self.disk.store(&self.key, &blob);
        }
    }
}

impl Drop for NativePipelineCache {
    fn drop(&mut self) {
        self.flush();
    }
}

pub(crate) fn compute_pso_key(
    info: &wgpu::AdapterInfo,
    shader_compiler: Option<&str>,
    shader_sources: &[&str],
) -> String {
    let adapter_tag = format!(
        "{:04x}:{:04x}:{}:{}:{}",
        info.vendor,
        info.device,
        info.driver,
        info.driver_info,
        shader_compiler.unwrap_or("default")
    );
    let backend_tag = format!("{:?}", info.backend);
    let mut descriptor = Vec::new();
    for src in shader_sources {
        descriptor.extend_from_slice(&(src.len() as u64).to_le_bytes());
        descriptor.extend_from_slice(src.as_bytes());
    }
    PipelineBinaryDiskCache::compute_key(&adapter_tag, &backend_tag, &descriptor)
}

#[cfg(test)]
mod tests {
    use super::compute_pso_key;

    fn sample_info(driver: &str) -> wgpu::AdapterInfo {
        wgpu::AdapterInfo {
            name: "Adapter".into(),
            vendor: 0x106b,
            device: 0x0001,
            device_type: wgpu::DeviceType::IntegratedGpu,
            device_pci_bus_id: String::new(),
            driver: driver.into(),
            driver_info: "1.0".into(),
            backend: wgpu::Backend::Metal,
            subgroup_min_size: 4,
            subgroup_max_size: 64,
            transient_saves_memory: Some(false),
            limit_bucket: None,
        }
    }

    #[test]
    fn pso_key_is_deterministic_content_free_hex_and_sensitive_to_driver_and_shaders() {
        let a = compute_pso_key(&sample_info("m1"), None, &["shader_a", "shader_b"]);
        let b = compute_pso_key(&sample_info("m1"), None, &["shader_a", "shader_b"]);
        let c = compute_pso_key(&sample_info("m2"), None, &["shader_a", "shader_b"]);
        let d = compute_pso_key(&sample_info("m1"), None, &["shader_a", "shader_c"]);
        assert_eq!(a, b);
        assert_eq!(a.len(), 64);
        assert!(a.bytes().all(|byte| byte.is_ascii_hexdigit()));
        assert_ne!(a, c);
        assert_ne!(a, d);
    }
}
