//! Full-screen Q12 draw into a private UAV. The source texture stays on
//! the renderer's queue and is sampled directly, with no texture-to-UAV copy.
use super::{Dx12, Q12Pipeline};
use std::mem::ManuallyDrop;
use windows::Win32::{
    Foundation::RECT,
    Graphics::{
        Direct3D::D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST,
        Direct3D12::*,
        Dxgi::Common::{DXGI_FORMAT_R8G8B8A8_UNORM, DXGI_SAMPLE_DESC},
    },
};

pub(super) fn create(
    device: &ID3D12Device,
    root: &ID3D12RootSignature,
    vs: &[u8],
    ps: &[u8],
    cached: &[u8],
) -> Option<ID3D12PipelineState> {
    let shader = |code: &[u8]| D3D12_SHADER_BYTECODE {
        pShaderBytecode: code.as_ptr().cast(),
        BytecodeLength: code.len(),
    };
    let mut desc = D3D12_GRAPHICS_PIPELINE_STATE_DESC {
        pRootSignature: ManuallyDrop::new(Some(root.clone())),
        VS: shader(vs),
        PS: shader(ps),
        PrimitiveTopologyType: D3D12_PRIMITIVE_TOPOLOGY_TYPE_TRIANGLE,
        RasterizerState: D3D12_RASTERIZER_DESC {
            FillMode: D3D12_FILL_MODE_SOLID,
            CullMode: D3D12_CULL_MODE_NONE,
            DepthClipEnable: true.into(),
            ..Default::default()
        },
        // Every pixel writes one disjoint uint. No render targets or depth.
        SampleMask: u32::MAX,
        SampleDesc: DXGI_SAMPLE_DESC {
            Count: 1,
            Quality: 0,
        },
        ..Default::default()
    };
    if !cached.is_empty() {
        desc.CachedPSO = D3D12_CACHED_PIPELINE_STATE {
            pCachedBlob: cached.as_ptr().cast(),
            CachedBlobSizeInBytes: cached.len(),
        };
    }
    // SAFETY: only the two fixed DXBCs and an authenticated same-key driver
    // blob are used. Their storage outlives this synchronous call.
    unsafe {
        let result = device.CreateGraphicsPipelineState(&desc);
        ManuallyDrop::drop(&mut desc.pRootSignature);
        result.ok()
    }
}

pub(super) fn prepare(
    encoder: &mut wgpu::CommandEncoder,
    source: &wgpu::Texture,
    output: &wgpu::Buffer,
) -> Result<(), &'static str> {
    if source.dimension() != wgpu::TextureDimension::D2
        || source.depth_or_array_layers() != 1
        || source.mip_level_count() != 1
        || !source
            .usage()
            .contains(wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::RENDER_ATTACHMENT)
    {
        return Err("DX12 preview requires one sampled color plane");
    }
    // Register the load with wgpu, including initialization of an unwritten
    // surface. The draw cannot observe uninitialized texture memory. Clear
    // the destination including row padding before exposing it to the copy.
    let view = source.create_view(&wgpu::TextureViewDescriptor::default());
    drop(encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
        color_attachments: &[Some(wgpu::RenderPassColorAttachment {
            view: &view,
            resolve_target: None,
            depth_slice: None,
            ops: wgpu::Operations {
                load: wgpu::LoadOp::Load,
                store: wgpu::StoreOp::Store,
            },
        })],
        ..Default::default()
    }));
    encoder.clear_buffer(output, 0, None);
    encoder.transition_resources(
        std::iter::empty(),
        std::iter::once(wgpu::TextureTransition {
            texture: source,
            selector: None,
            state: wgpu::TextureUses::RESOURCE,
        }),
    );
    Ok(())
}

/// The caller owns the private output and submits this list between the
/// wgpu RESOURCE / UAV transitions and the final staging copy on one queue.
pub(super) unsafe fn record(
    owner: &Q12Pipeline,
    list: &ID3D12GraphicsCommandList,
    source: &wgpu::Texture,
    output: &ID3D12Resource,
    extent: wgpu::Extent3d,
    stride: u32,
) -> Result<ID3D12DescriptorHeap, &'static str> {
    // SAFETY: the HAL guard pins this texture for recording. It has a single
    // RGBA8 mip and layer, validated above. Its owner and the unique descriptor
    // heap are retained through the final queue fence. No descriptor reuse.
    unsafe {
        let texture = source
            .as_hal::<Dx12>()
            .ok_or("DX12 preview source unavailable")?;
        let resource = texture.raw_resource();
        let mut parent: Option<ID3D12Device> = None;
        resource
            .GetDevice(&mut parent)
            .map_err(|_| "DX12 preview device unavailable")?;
        if parent.as_ref() != Some(&owner.device) {
            return Err("DX12 preview source device mismatch");
        }
        let heap: ID3D12DescriptorHeap = owner
            .device
            .CreateDescriptorHeap(&D3D12_DESCRIPTOR_HEAP_DESC {
                Type: D3D12_DESCRIPTOR_HEAP_TYPE_CBV_SRV_UAV,
                NumDescriptors: 1,
                Flags: D3D12_DESCRIPTOR_HEAP_FLAG_SHADER_VISIBLE,
                NodeMask: 0,
            })
            .map_err(|_| "DX12 preview descriptor unavailable")?;
        let srv = D3D12_SHADER_RESOURCE_VIEW_DESC {
            Format: DXGI_FORMAT_R8G8B8A8_UNORM,
            ViewDimension: D3D12_SRV_DIMENSION_TEXTURE2D,
            Shader4ComponentMapping: D3D12_DEFAULT_SHADER_4_COMPONENT_MAPPING,
            Anonymous: D3D12_SHADER_RESOURCE_VIEW_DESC_0 {
                Texture2D: D3D12_TEX2D_SRV {
                    MipLevels: 1,
                    ..Default::default()
                },
            },
        };
        owner.device.CreateShaderResourceView(
            resource,
            Some(&srv),
            heap.GetCPUDescriptorHandleForHeapStart(),
        );
        list.SetGraphicsRootSignature(&owner.root);
        list.SetDescriptorHeaps(&[Some(heap.clone())]);
        list.SetGraphicsRootDescriptorTable(2, heap.GetGPUDescriptorHandleForHeapStart());
        list.SetGraphicsRootUnorderedAccessView(0, output.GetGPUVirtualAddress());
        for (offset, value) in [extent.width, extent.height, stride]
            .into_iter()
            .enumerate()
        {
            list.SetGraphicsRoot32BitConstant(1, value, offset as u32);
        }
        list.RSSetViewports(&[D3D12_VIEWPORT {
            Width: extent.width as f32,
            Height: extent.height as f32,
            MaxDepth: 1.,
            ..Default::default()
        }]);
        list.RSSetScissorRects(&[RECT {
            left: 0,
            top: 0,
            right: extent.width as i32,
            bottom: extent.height as i32,
        }]);
        list.IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
        list.DrawInstanced(3, 1, 0, 0);
        Ok(heap)
    }
}
