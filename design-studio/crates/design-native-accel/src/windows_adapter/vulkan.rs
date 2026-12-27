//! Restrict ICD discovery only inside the dedicated design-render process.
//! The loader still resolves installed drivers, never a caller-provided path.
//! A missing or ignored filter falls through to ordinary LUID matching.
const SELECT: &str = "VK_LOADER_DRIVERS_SELECT";
const OVERRIDES: [&str; 6] = [
    SELECT,
    "VK_LOADER_DRIVERS_DISABLE",
    "VK_ICD_FILENAMES",
    "VK_DRIVER_FILES",
    "VK_ADD_DRIVER_FILES",
    "VK_LOADER_SETTINGS_PATH",
];

fn manifest(vendor: u32, integrated: bool, configured: bool) -> Option<&'static str> {
    if configured || !cfg!(target_arch = "x86_64") {
        return None;
    }
    match (vendor, integrated) {
        (0x8086, true) => Some("igvk64.json"),
        (0x10de, false) => Some("nv-vk64.json"),
        _ => None,
    }
}

/// Scope the hint to vkCreateInstance only. Called under the Windows startup
/// mutex. Library clients never enter this path. Explicit Vulkan requires
/// a host GPU preference and still has to match the preferred hardware.
pub fn render_instance(vendor: u32, integrated: bool) -> wgpu::Instance {
    let configured = OVERRIDES.iter().any(|key| std::env::var_os(key).is_some());
    let _hint = manifest(vendor, integrated, configured).map(DriverHint::install);
    let mut desc = wgpu::InstanceDescriptor::new_without_display_handle();
    desc.backends = wgpu::Backends::VULKAN;
    wgpu::Instance::new(desc)
}

struct DriverHint(&'static str);
impl DriverHint {
    fn install(name: &'static str) -> Self {
        // SAFETY: Windows supports concurrent environment access. This module
        // is Windows-only, and the names and values are static ASCII literals.
        unsafe { std::env::set_var(SELECT, name) };
        Self(name)
    }
}

impl Drop for DriverHint {
    fn drop(&mut self) {
        if std::env::var_os(SELECT).as_deref() == Some(std::ffi::OsStr::new(self.0)) {
            // SAFETY: same Windows-only environment guarantee as install().
            unsafe { std::env::remove_var(SELECT) };
        }
    }
}

#[test]
fn only_known_windows_icds_without_host_overrides_are_filtered() {
    for (vendor, integrated) in [(0x8086, false), (0x10de, true), (0x1002, false), (0, true)] {
        assert_eq!(manifest(vendor, integrated, false), None);
    }
    for (vendor, integrated, expected) in [
        (0x8086, true, "igvk64.json"),
        (0x10de, false, "nv-vk64.json"),
    ] {
        assert_eq!(manifest(vendor, integrated, true), None);
        if cfg!(target_arch = "x86_64") {
            assert_eq!(manifest(vendor, integrated, false), Some(expected));
        }
    }
}
