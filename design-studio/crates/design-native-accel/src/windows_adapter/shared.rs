//! A same-device RGBA8 staging surface for Electron. No persistent mapping,
//! CPU pixels, cross-adapter sharing or caller-supplied handle.
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use wgpu::{TextureFormat, TextureUses, hal::api::Dx12};
use windows::Win32::{
    Foundation::GENERIC_ALL,
    Graphics::{Direct3D12::*, Dxgi::Common::*},
};

// DXGI and Chromium can both list a second alias for an Optimus GPU.
// Require a single matching physical graphics adapter in DXCore, and
// compare its boot-local identity against the actual D3D12 producer.
// Electron reports only PCI IDs. Two physical cards with the same IDs
// cannot be distinguished, so refuse the shared path in that case.
fn unique_producer(dx: &ID3D12Device, vendor: u32, device: u32) -> Option<()> {
    use windows::Win32::{Foundation::LUID, Graphics::DXCore::*};
    let core = super::dxcore_factory()?;
    // SAFETY: the factory and its library outlive all queried interfaces.
    // Each property buffer has the exact size and type specified by DXCore.
    unsafe {
        let list: IDXCoreAdapterList = core
            .factory
            .CreateAdapterList(&[DXCORE_ADAPTER_ATTRIBUTE_D3D12_GRAPHICS])
            .ok()?;
        let expected = super::identity(dx.GetAdapterLuid())?;
        let mut matched = false;
        for index in 0..list.GetAdapterCount() {
            let card: IDXCoreAdapter = list.GetAdapter(index).ok()?;
            let mut hardware = 0u8;
            card.GetProperty(IsHardware, 1, std::ptr::from_mut(&mut hardware).cast())
                .ok()?;
            if hardware == 0 {
                continue;
            }
            let mut id = DXCoreHardwareID::default();
            card.GetProperty(
                HardwareID,
                std::mem::size_of_val(&id),
                std::ptr::from_mut(&mut id).cast(),
            )
            .ok()?;
            if (id.vendorID, id.deviceID) != (vendor, device) {
                continue;
            }
            let mut luid = LUID::default();
            card.GetProperty(
                InstanceLuid,
                std::mem::size_of_val(&luid),
                std::ptr::from_mut(&mut luid).cast(),
            )
            .ok()?;
            if matched || super::identity(luid)? != expected {
                return None;
            }
            matched = true;
        }
        (matched && !list.IsStale()).then_some(())
    }
}

pub struct SharedRgba {
    texture: wgpu::Texture,
    handle: OwnedHandle,
}

impl SharedRgba {
    pub fn new(device: &wgpu::Device, size: wgpu::Extent3d) -> Option<Self> {
        if size.depth_or_array_layers != 1
            || size.width == 0
            || size.height == 0
            || u64::from(size.width) * u64::from(size.height) > 4096 * 4096
            || size.width.max(size.height) > device.limits().max_texture_dimension_2d
        {
            return None;
        }
        let heap = D3D12_HEAP_PROPERTIES {
            Type: D3D12_HEAP_TYPE_DEFAULT,
            CreationNodeMask: 1,
            VisibleNodeMask: 1,
            ..Default::default()
        };
        let desc = D3D12_RESOURCE_DESC {
            Dimension: D3D12_RESOURCE_DIMENSION_TEXTURE2D,
            Width: size.width.into(),
            Height: size.height,
            DepthOrArraySize: 1,
            MipLevels: 1,
            Format: DXGI_FORMAT_R8G8B8A8_UNORM,
            SampleDesc: DXGI_SAMPLE_DESC {
                Count: 1,
                Quality: 0,
            },
            Layout: D3D12_TEXTURE_LAYOUT_UNKNOWN,
            // Chromium opens the NT handle as an ANGLE D3D11 texture.
            // Its render-target and shader-resource views must both be legal.
            Flags: D3D12_RESOURCE_FLAG_ALLOW_RENDER_TARGET
                | D3D12_RESOURCE_FLAG_ALLOW_SIMULTANEOUS_ACCESS,
            ..Default::default()
        };
        // SAFETY: pin the actual rendering device. A default shared heap is
        // initialized by D3D12. Only the returned resource owns its storage.
        let info = device.adapter_info();
        let (raw, handle) = unsafe {
            let guard = device.as_hal::<Dx12>()?;
            let dx = guard.raw_device();
            unique_producer(dx, info.vendor, info.device)?;
            let mut resource: Option<ID3D12Resource> = None;
            dx.CreateCommittedResource(
                &heap,
                D3D12_HEAP_FLAG_SHARED,
                &desc,
                D3D12_RESOURCE_STATE_COMMON,
                None,
                &mut resource,
            )
            .ok()?;
            let resource = resource?;
            let handle = dx
                .CreateSharedHandle(&resource, None, GENERIC_ALL.0, None)
                .ok()?;
            (resource, OwnedHandle::from_raw_handle(handle.0))
        };
        let descriptor = wgpu::TextureDescriptor {
            label: Some("Windows shared preview"),
            size,
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format: TextureFormat::Rgba8Unorm,
            usage: wgpu::TextureUsages::COPY_DST
                | wgpu::TextureUsages::RENDER_ATTACHMENT
                | wgpu::TextureUsages::TEXTURE_BINDING,
            view_formats: &[],
        };
        // SAFETY: descriptor exactly matches the fresh resource and device.
        // DX12 COMMON == PRESENT. wgpu owns the COM reference from here on.
        let texture = unsafe {
            let native = wgpu::hal::dx12::Device::texture_from_raw(
                raw,
                descriptor.format,
                descriptor.dimension,
                size,
                1,
                1,
            );
            device.create_texture_from_hal::<Dx12>(native, &descriptor, TextureUses::PRESENT)
        };
        Some(Self { texture, handle })
    }

    pub fn size(&self) -> wgpu::Extent3d {
        self.texture.size()
    }

    pub fn copy(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        source: &wgpu::Texture,
    ) -> Option<[u8; 8]> {
        if source.format() != TextureFormat::Rgba8Unorm
            || source.size() != self.size()
            || source.sample_count() != 1
            || !source.usage().contains(wgpu::TextureUsages::COPY_SRC)
        {
            return None;
        }
        let mut encoder = device.create_command_encoder(&Default::default());
        encoder.copy_texture_to_texture(
            source.as_image_copy(),
            self.texture.as_image_copy(),
            self.size(),
        );
        encoder.transition_resources(
            std::iter::empty(),
            std::iter::once(wgpu::TextureTransition {
                texture: &self.texture,
                selector: None,
                state: TextureUses::PRESENT,
            }),
        );
        // Electron imports an NT handle without a producer fence. Publish
        // only after this copy and the transition back to COMMON complete.
        let submission = queue.submit([encoder.finish()]);
        device
            .poll(wgpu::PollType::Wait {
                submission_index: Some(submission),
                timeout: Some(std::time::Duration::from_secs(5)),
            })
            .ok()?;
        Some((self.handle.as_raw_handle() as usize as u64).to_ne_bytes())
    }
}
