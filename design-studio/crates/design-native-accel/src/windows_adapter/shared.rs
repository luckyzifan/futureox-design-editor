//! A same-device RGBA8 staging surface for Electron. No persistent mapping,
//! CPU pixels, cross-adapter sharing or caller-supplied handle.
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use wgpu::{TextureFormat, TextureUses, hal::api::Dx12};
use windows::Win32::{
    Foundation::GENERIC_ALL,
    Graphics::{Direct3D12::*, Dxgi::Common::*},
};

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
        let (raw, handle) = unsafe {
            let guard = device.as_hal::<Dx12>()?;
            let dx = guard.raw_device();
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
