//! Persistent compiled pixel shaders for one- and four-target Windows DX12 passes.
//! wgpu 30 exposes PIPELINE_CACHE on Vulkan, not on DX12. Only the fixed
//! Vector inputs layout below can use this path. All other pipelines use
//! wgpu's compiler and its normal driver-managed PSO cache.
use super::{LIMIT, protect};
use sha2::{Digest, Sha256};
use std::{borrow::Cow, ffi::CString, path::PathBuf};
use wgpu::naga::{self, back::hlsl};
use windows::Win32::Graphics::Direct3D::{Dxc, Fxc};
use windows::core::{Interface, PCSTR, PCWSTR};

pub(super) mod preview;

enum Compiler {
    Fxc,
    Dxc(PathBuf),
}

pub struct Dx12Fragments {
    compiler: Compiler,
    identity: Sha256,
}

#[derive(Clone, Copy)]
pub enum Fragment {
    Paint(u32),
    Planes(u32),
    Filter,
    Area,
    AreaPlanes,
}

// wgpu-hal 30 formats CheckInterfaceSupport(IDXGIDevice) as four WORDs
// and substitutes 0.0.0.0 on failure. Never share that sentinel across
// unknown drivers. Leave Vulkan's vendor-specific driver strings opaque.
fn known_dxgi_driver(version: &str) -> bool {
    let mut fields = version.split('.');
    let mut known = false;
    for _ in 0..4 {
        let Some(field) = fields.next() else {
            return false;
        };
        if field.is_empty() || !field.bytes().all(|v| v.is_ascii_digit()) {
            return false;
        }
        let Ok(value) = field.parse::<u16>() else {
            return false;
        };
        known |= value != 0;
    }
    known && fields.next().is_none()
}

impl Dx12Fragments {
    pub fn new(info: &wgpu::AdapterInfo, compiler: Option<&str>) -> Option<Self> {
        if info.backend != wgpu::Backend::Dx12
            || !known_dxgi_driver(&info.driver)
            || !matches!(
                info.device_type,
                wgpu::DeviceType::DiscreteGpu | wgpu::DeviceType::IntegratedGpu
            )
        {
            return None;
        }
        let mut identity = Sha256::new();
        identity.update(b"futureox:dx12:wgpu-30.0.1:float-fragment-v1\0");
        identity.update(info.vendor.to_le_bytes());
        identity.update(info.device.to_le_bytes());
        for field in [&*info.driver, &*info.driver_info, compiler?] {
            identity.update(field.as_bytes());
            identity.update([0]);
        }
        let compiler = match compiler? {
            "fxc" => Compiler::Fxc,
            "dynamic-dxc" => {
                // Use only the module already loaded by the host-selected
                // wgpu compiler. Do not probe PATH or load another library.
                let raw = std::env::var("FUTUREOX_DX12_COMPILER").ok()?;
                let path = PathBuf::from(raw.trim().split_once(':')?.1.trim());
                if !path.is_absolute() {
                    return None;
                }
                let meta = path.metadata().ok()?;
                let date = meta
                    .modified()
                    .ok()?
                    .duration_since(std::time::UNIX_EPOCH)
                    .ok()?;
                identity.update(path.as_os_str().as_encoded_bytes());
                identity.update(meta.len().to_le_bytes());
                identity.update(date.as_nanos().to_le_bytes());
                Compiler::Dxc(path)
            }
            _ => return None,
        };
        Some(Self { compiler, identity })
    }

    /// The renderer supplies only its static, specialized compositor WGSL.
    /// Construct the cache key here, including the independently resolved
    /// mode override. A miss never substitutes a different shader.
    pub fn fragment(
        &self,
        device: &wgpu::Device,
        source: &str,
        stage: Fragment,
        load: impl FnOnce(&str) -> Option<Vec<u8>>,
        save: impl FnOnce(&str, &[u8]),
    ) -> Option<wgpu::ShaderModule> {
        if !device
            .features()
            .contains(wgpu::Features::PASSTHROUGH_SHADERS)
        {
            return None;
        }
        let (name, mode) = match stage {
            Fragment::Paint(mode) | Fragment::Planes(mode)
                if (source.contains("const BYTE_SURFACE:bool=false;")
                    || source.contains("const BYTE_SURFACE:bool=true;"))
                    && source.contains("override COMPOSITOR_MODE:i32=-1;") =>
            {
                let name = if matches!(stage, Fragment::Planes(_)) {
                    "fragmentPlanes"
                } else {
                    "fragment"
                };
                (name, Some(mode))
            }
            Fragment::Filter if !source.contains("override ") => ("fragment", None),
            Fragment::Area if !source.contains("override ") => ("areaFragment", None),
            Fragment::AreaPlanes if !source.contains("override ") => ("areaPlanesFragment", None),
            _ => return None,
        };
        let mut hash = self.identity.clone();
        hash.update(name.as_bytes());
        hash.update(mode.unwrap_or(u32::MAX).to_le_bytes());
        hash.update(source.as_bytes());
        let key = format!("{:x}", hash.finalize());
        let cached = load(&key).and_then(|sealed| protect(&sealed, &key, false));
        let code = if let Some(code) = cached {
            code
        } else {
            let (hlsl, entry) = translate(
                source,
                name,
                mode,
                matches!(self.compiler, Compiler::Dxc(_)),
            )?;
            let code = match &self.compiler {
                Compiler::Fxc => compile_fxc(&hlsl, &entry, windows::core::s!("ps_5_1"))?,
                Compiler::Dxc(path) => dxc(&hlsl, &entry, path)?,
            };
            if let Some(sealed) = protect(&code, &key, true) {
                save(&key, &sealed);
            }
            code
        };
        if code.len() < 32 || !code.starts_with(b"DXBC") {
            return None;
        }
        // SAFETY: the only bytecode above is the output of the system FXC
        // or host DXC for validated WGSL with bounds and loop guards enabled,
        // or its authenticated same-key copy. D3D12 consumes one native
        // pixel shader per stage. Vertex input stays on the wgpu WGSL path.
        let entry = wgpu::PassthroughShaderEntryPoint {
            name: Cow::Borrowed(name),
            workgroup_size: (0, 0, 0),
        };
        Some(unsafe {
            device.create_shader_module_passthrough(wgpu::ShaderModuleDescriptorPassthrough {
                label: Some("Cached Windows compositor fragment"),
                entry_points: Cow::Owned(vec![entry]),
                dxil: Some(Cow::Owned(code)),
                spirv: None,
                hlsl: None,
                metallib: None,
                msl: None,
                glsl: None,
                wgsl: None,
            })
        })
    }
}

fn translate(source: &str, name: &str, mode: Option<u32>, dxc: bool) -> Option<(String, String)> {
    use naga::{
        AddressSpace, ShaderStage,
        valid::{Capabilities, ValidationFlags, Validator},
    };
    let module = naga::front::wgsl::parse_str(source).ok()?;
    let info = Validator::new(ValidationFlags::all(), Capabilities::default())
        .validate(&module)
        .ok()?;
    let constants = mode
        .into_iter()
        .map(|mode| ("COMPOSITOR_MODE".to_owned(), f64::from(mode)))
        .collect();
    let stage = ShaderStage::Fragment;
    let (module, info) = naga::back::pipeline_constants::process_overrides(
        &module,
        &info,
        Some((stage, name)),
        &constants,
    )
    .ok()?;
    // wgpu-core 30 sorts group entries by binding. DX12 assigns b0 to
    // the dynamic uniform and t0..t4 to the five ordered SRVs. Refuse
    // unexpected resources rather than synthesizing missing bindings.
    let mut options = hlsl::Options {
        shader_model: if dxc {
            hlsl::ShaderModel::V6_0
        } else {
            hlsl::ShaderModel::V5_1
        },
        fake_missing_bindings: false,
        restrict_indexing: true,
        force_loop_bounding: true,
        ..Default::default()
    };
    for (_, variable) in module.global_variables.iter() {
        let Some(binding) = variable.binding else {
            continue;
        };
        if binding.group != 0 {
            return None;
        }
        let register = match (binding.binding, variable.space) {
            (0, AddressSpace::Uniform) => 0,
            (1..=3 | 5, AddressSpace::Handle)
                if matches!(
                    module.types[variable.ty].inner,
                    naga::TypeInner::Image {
                        dim: naga::ImageDimension::D2,
                        arrayed: false,
                        class: naga::ImageClass::Sampled {
                            kind: naga::ScalarKind::Float,
                            multi: false
                        }
                    }
                ) =>
            {
                binding.binding - 1
            }
            (4, AddressSpace::Storage { access }) if access == naga::StorageAccess::LOAD => 3,
            _ => return None,
        };
        options.binding_map.insert(
            binding,
            hlsl::BindTarget {
                register,
                restrict_indexing: true,
                ..Default::default()
            },
        );
    }
    let pipeline = hlsl::PipelineOptions {
        entry_point: Some((stage, name.into())),
    };
    let mut text = String::new();
    let mut writer = hlsl::Writer::new(&mut text, &options, &pipeline);
    let mut reflection = writer.write(&module, &info, None).ok()?;
    let name = reflection.entry_point_names.pop()?.ok()?;
    Some((text, name))
}

fn compile_fxc(source: &str, entry: &str, target: PCSTR) -> Option<Vec<u8>> {
    let name = CString::new(entry).ok()?;
    let mut blob = None;
    // SAFETY: Naga emits a length-delimited UTF-8 source. No file includes,
    // defines or callbacks. Copy the result while its COM owner is alive.
    unsafe {
        Fxc::D3DCompile(
            source.as_ptr().cast(),
            source.len(),
            PCSTR::null(),
            None,
            None,
            PCSTR(name.as_ptr().cast()),
            target,
            Fxc::D3DCOMPILE_ENABLE_STRICTNESS,
            0,
            &mut blob,
            None,
        )
        .ok()?;
        let blob = blob?;
        let size = blob.GetBufferSize();
        if !(32..=LIMIT).contains(&size) {
            return None;
        }
        Some(std::slice::from_raw_parts(blob.GetBufferPointer().cast(), size).to_vec())
    }
}

fn dxc(source: &str, entry: &str, path: &std::path::Path) -> Option<Vec<u8>> {
    use windows::core::{GUID, HRESULT, w};
    type Create =
        unsafe extern "system" fn(*const GUID, *const GUID, *mut *mut std::ffi::c_void) -> HRESULT;
    let library = libloading::os::windows::Library::open_already_loaded(path).ok()?;
    let mut name: Vec<_> = entry.encode_utf16().collect();
    name.push(0);
    let args = [
        w!("-E"),
        PCWSTR(name.as_ptr()),
        w!("-T"),
        w!("ps_6_0"),
        w!("-HV"),
        w!("2018"),
        w!("-no-warnings"),
        Dxc::DXC_ARG_ENABLE_STRICTNESS,
    ];
    let buffer = Dxc::DxcBuffer {
        Ptr: source.as_ptr().cast(),
        Size: source.len(),
        Encoding: Dxc::DXC_CP_UTF8.0,
    };
    // SAFETY: SDK DxcCreateInstance ABI. Keep the loaded module, arguments
    // and input alive until compilation and result ownership have ended.
    unsafe {
        let create = library.get::<Create>(b"DxcCreateInstance\0").ok()?;
        let mut raw = std::ptr::null_mut();
        create(&Dxc::CLSID_DxcCompiler, &Dxc::IDxcCompiler3::IID, &mut raw)
            .ok()
            .ok()?;
        if raw.is_null() {
            return None;
        }
        let compiler = Dxc::IDxcCompiler3::from_raw(raw);
        let result: Dxc::IDxcResult = compiler.Compile(&buffer, Some(&args), None).ok()?;
        result.GetStatus().ok()?.ok().ok()?;
        let blob = result.GetResult().ok()?;
        let size = blob.GetBufferSize();
        if !(32..=LIMIT).contains(&size) {
            return None;
        }
        Some(std::slice::from_raw_parts(blob.GetBufferPointer().cast(), size).to_vec())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample_info(driver: &str) -> wgpu::AdapterInfo {
        wgpu::AdapterInfo {
            name: "Adapter".into(),
            vendor: 0x10de,
            device: 0x0001,
            device_type: wgpu::DeviceType::DiscreteGpu,
            device_pci_bus_id: String::new(),
            driver: driver.into(),
            driver_info: "1.0".into(),
            backend: wgpu::Backend::Dx12,
            subgroup_min_size: 4,
            subgroup_max_size: 64,
            transient_saves_memory: Some(false),
            limit_bucket: None,
        }
    }

    #[test]
    fn dxgi_driver_versions_do_not_alias_unknown_or_upgraded_devices() {
        for value in [
            "",
            "0.0.0.0",
            "31.0.101",
            "32.0.0.65536",
            "32.0.1.+2",
            "1.2.3.4.5",
            "Mesa 24.1",
        ] {
            assert!(Dx12Fragments::new(&sample_info(value), Some("fxc")).is_none());
        }
        let mut keys = std::collections::HashSet::new();
        for version in [
            "32.0.15.6607",
            "32.0.15.6608",
            "31.0.101.4502",
            "31.0.24027.1012",
            "31.0.24027.1011",
        ] {
            assert!(known_dxgi_driver(version));
            let mut info = sample_info(version);
            for vendor in [0x8086, 0x1002, 0x10de] {
                info.vendor = vendor;
                let fragments = Dx12Fragments::new(&info, Some("fxc")).unwrap();
                assert!(keys.insert(fragments.identity.finalize()));
            }
        }
    }
}
