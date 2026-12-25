//! Bounded, content-free binary `wgpu::PipelineCache` disk persistence.
//!
//! Keeps `design-gpu` strictly `#![forbid(unsafe_code)]`: the trusted host
//! (e.g. `design-desktop-napi`) supplies a validated [`PipelineCacheFactory`]
//! that wraps `unsafe { device.create_pipeline_cache(...) }` behind an explicit
//! `Features::PIPELINE_CACHE` check and `fallback: true`, while this module
//! manages SHA-256 keying, bounded disk reads, and atomic writes via
//! [`PipelineBinaryDiskCache`].

use crate::zero_copy_surface::PipelineBinaryDiskCache;
use std::path::Path;

/// Host-supplied audited constructor for `wgpu::PipelineCache`.
pub type PipelineCacheFactory =
    fn(&wgpu::Device, &wgpu::AdapterInfo, Option<&[u8]>) -> Option<wgpu::PipelineCache>;

pub(crate) struct NativePipelineCache {
    cache: wgpu::PipelineCache,
    disk: PipelineBinaryDiskCache,
    key: String,
}

impl NativePipelineCache {
    pub(crate) fn open(
        dir: &Path,
        info: &wgpu::AdapterInfo,
        shader_compiler: Option<&str>,
        shader_sources: &[&str],
        device: &wgpu::Device,
        factory: PipelineCacheFactory,
    ) -> Option<Self> {
        if !device.features().contains(wgpu::Features::PIPELINE_CACHE) {
            return None;
        }
        let disk = PipelineBinaryDiskCache::new(dir);
        let key = compute_pso_key(info, shader_compiler, shader_sources);
        let initial = disk.load(&key).ok().flatten();
        let cache = factory(device, info, initial.as_deref())?;
        Some(Self { cache, disk, key })
    }

    pub(crate) fn handle(&self) -> &wgpu::PipelineCache {
        &self.cache
    }

    pub(crate) fn flush(&self) {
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
