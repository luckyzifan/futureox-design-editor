//! Opt-in native resolve on the renderer's existing D3D12 queue.
mod graphics;
use super::{Compiler, Dx12Fragments, LIMIT, protect};
use sha2::Digest;
use std::mem::ManuallyDrop;
use wgpu::hal::api::Dx12;
use windows::{
    Win32::Graphics::{Direct3D::Fxc, Direct3D12::*},
    core::Interface,
};

const SOURCE: &str = include_str!("preview.hlsl");
pub const PREVIEW_LIMIT: u64 = 16 << 20;

pub struct Q12Pipeline {
    device: ID3D12Device,
    root: ID3D12RootSignature,
    pipeline: ID3D12PipelineState,
    graphics: bool,
}

impl Dx12Fragments {
    /// The fixed shader, compiler output, adapter and driver all contribute to
    /// the key. The bool records actual driver acceptance of the previous PSO.
    pub fn q12_pipeline(
        &self,
        device: &wgpu::Device,
        load: impl FnOnce(&str) -> Option<Vec<u8>>,
        save: impl FnOnce(&str, &[u8]),
    ) -> Result<(Q12Pipeline, bool), &'static str> {
        if !matches!(self.compiler, Compiler::Fxc) {
            return Err("DX12 preview requires the host FXC compiler");
        }
        let graphics = std::env::var("FUTUREOX_DX12_Q12_PREVIEW").as_deref() == Ok("graphics");
        let vertex = if graphics {
            Some(
                super::compile_fxc(SOURCE, "previewVertex", windows::core::s!("vs_5_1"))
                    .ok_or("DX12 preview vertex compilation failed")?,
            )
        } else {
            None
        };
        let code = if graphics {
            super::compile_fxc(SOURCE, "resolve", windows::core::s!("ps_5_1"))
        } else {
            super::compile_fxc(SOURCE, "main", windows::core::s!("cs_5_1"))
        }
        .ok_or("DX12 preview compilation failed")?;
        let mut hash = self.identity.clone();
        if let Some(vs) = &vertex {
            hash.update(b"native-graphics-q12-rgba8-pso-v1\0");
            hash.update((vs.len() as u64).to_le_bytes());
            hash.update(vs);
        } else {
            hash.update(b"native-compute-q12-pso-v1\0");
        }
        hash.update(&code);
        let key = format!("{:x}", hash.finalize());
        let cached = load(&key).and_then(|blob| protect(&blob, &key, false));
        // SAFETY: hold the HAL guard while acquiring our own COM reference.
        let device = unsafe { device.as_hal::<Dx12>() }
            .ok_or("DX12 device required")?
            .raw_device()
            .clone();
        // SAFETY: both slices are derived from the same compiler-owned DXBC,
        // and the signature blob lives until CreateRootSignature returns.
        let root: ID3D12RootSignature = unsafe {
            let part = Fxc::D3DGetBlobPart(
                code.as_ptr().cast(),
                code.len(),
                Fxc::D3D_BLOB_ROOT_SIGNATURE,
                0,
            )
            .map_err(|_| "DX12 preview signature missing")?;
            let data =
                std::slice::from_raw_parts(part.GetBufferPointer().cast(), part.GetBufferSize());
            device
                .CreateRootSignature(0, data)
                .map_err(|_| "DX12 preview signature rejected")?
        };
        let create = |bytes: &[u8]| {
            if let Some(vs) = &vertex {
                return graphics::create(&device, &root, vs, &code, bytes);
            }
            let mut desc = D3D12_COMPUTE_PIPELINE_STATE_DESC {
                pRootSignature: ManuallyDrop::new(Some(root.clone())),
                CS: D3D12_SHADER_BYTECODE {
                    pShaderBytecode: code.as_ptr().cast(),
                    BytecodeLength: code.len(),
                },
                ..Default::default()
            };
            if !bytes.is_empty() {
                desc.CachedPSO = D3D12_CACHED_PIPELINE_STATE {
                    pCachedBlob: bytes.as_ptr().cast(),
                    CachedBlobSizeInBytes: bytes.len(),
                };
            }
            // SAFETY: pointers stay live across the synchronous call. Release
            // the descriptor's one cloned root reference on both outcomes.
            unsafe {
                let result = device.CreateComputePipelineState::<ID3D12PipelineState>(&desc);
                ManuallyDrop::drop(&mut desc.pRootSignature);
                result.ok()
            }
        };
        let warm = cached.as_deref().and_then(create);
        let hit = warm.is_some();
        let pipeline = warm
            .or_else(|| create(&[]))
            .ok_or("DX12 preview pipeline rejected")?;
        if !hit {
            // SAFETY: the driver owns this blob until the COM owner drops.
            // Do not persist unsealed bytes, input data, or resource handles.
            if let Ok(blob) = unsafe { pipeline.GetCachedBlob() } {
                let n = unsafe { blob.GetBufferSize() };
                if (1..=LIMIT).contains(&n) {
                    let bytes =
                        unsafe { std::slice::from_raw_parts(blob.GetBufferPointer().cast(), n) };
                    if let Some(sealed) = protect(bytes, &key, true) {
                        save(&key, &sealed);
                    }
                }
            }
        }
        Ok((
            Q12Pipeline {
                device,
                root,
                pipeline,
                graphics,
            },
            hit,
        ))
    }
}

impl Q12Pipeline {
    /// Called after flushing the source texture. Copies, dispatch and readback
    /// use a single direct queue. The private UAV is never mapped by the host.
    pub fn submit(
        &self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        source: &wgpu::Texture,
        extent: wgpu::Extent3d,
        output: &wgpu::Buffer,
    ) -> Result<wgpu::SubmissionIndex, &'static str> {
        let stride = extent
            .width
            .checked_mul(4)
            .and_then(|n| n.checked_next_multiple_of(256))
            .ok_or("DX12 preview width exceeds limit")?;
        let bytes = u64::from(stride) * u64::from(extent.height);
        if !(4..=PREVIEW_LIMIT).contains(&bytes)
            || extent.depth_or_array_layers != 1
            || extent.width > source.width()
            || extent.height > source.height()
            || source.format() != wgpu::TextureFormat::Rgba8Unorm
            || source.sample_count() != 1
            || !source.usage().contains(wgpu::TextureUsages::COPY_SRC)
            || output.size() < bytes
            || !output.usage().contains(wgpu::BufferUsages::COPY_DST)
        {
            return Err("Invalid DX12 preview surface");
        }
        // SAFETY: use only COM clones from live HAL guards. Reject mixing
        // devices and queues before creating or submitting any work.
        let raw_queue = unsafe { queue.as_hal::<Dx12>() }
            .ok_or("DX12 queue required")?
            .as_raw()
            .clone();
        {
            let raw = unsafe { device.as_hal::<Dx12>() }.ok_or("DX12 device required")?;
            if raw.raw_device() != &self.device || raw.raw_queue() != &raw_queue {
                return Err("DX12 preview device mismatch");
            }
        }
        let buffer = device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("Private DX12 Q12 storage"),
            size: bytes,
            mapped_at_creation: false,
            usage: wgpu::BufferUsages::COPY_DST
                | wgpu::BufferUsages::COPY_SRC
                | wgpu::BufferUsages::STORAGE,
        });
        let mut copy = device.create_command_encoder(&Default::default());
        if self.graphics {
            graphics::prepare(&mut copy, source, &buffer)?;
        } else {
            copy.copy_texture_to_buffer(
                source.as_image_copy(),
                wgpu::TexelCopyBufferInfo {
                    buffer: &buffer,
                    layout: wgpu::TexelCopyBufferLayout {
                        offset: 0,
                        bytes_per_row: Some(stride),
                        rows_per_image: Some(extent.height),
                    },
                },
                extent,
            );
        }
        copy.transition_resources(
            std::iter::once(wgpu::BufferTransition {
                buffer: &buffer,
                state: wgpu::BufferUses::STORAGE_READ_WRITE,
            }),
            std::iter::empty(),
        );
        let mut read = device.create_command_encoder(&Default::default());
        read.copy_buffer_to_buffer(&buffer, 0, output, 0, bytes);
        let read = read.finish();
        // SAFETY: the private root UAV covers the padded plane. The optional
        // SRV is read-only and transitioned on this queue before the draw.
        let (allocator, list, views) = unsafe {
            let raw = buffer
                .as_hal::<Dx12>()
                .ok_or("DX12 preview storage unavailable")?;
            let allocator: ID3D12CommandAllocator = self
                .device
                .CreateCommandAllocator(D3D12_COMMAND_LIST_TYPE_DIRECT)
                .map_err(|_| "DX12 preview allocator unavailable")?;
            let list: ID3D12GraphicsCommandList = self
                .device
                .CreateCommandList(
                    0,
                    D3D12_COMMAND_LIST_TYPE_DIRECT,
                    &allocator,
                    &self.pipeline,
                )
                .map_err(|_| "DX12 preview list unavailable")?;
            let views = if self.graphics {
                Some(graphics::record(
                    self,
                    &list,
                    source,
                    raw.raw_resource(),
                    extent,
                    stride,
                )?)
            } else {
                list.SetComputeRootSignature(&self.root);
                list.SetComputeRootUnorderedAccessView(
                    0,
                    raw.raw_resource().GetGPUVirtualAddress(),
                );
                list.SetComputeRoot32BitConstant(1, extent.width, 0);
                list.SetComputeRoot32BitConstant(1, extent.height, 1);
                list.SetComputeRoot32BitConstant(1, stride, 2);
                list.Dispatch(extent.width.div_ceil(16), extent.height.div_ceil(16), 1);
                None
            };
            list.Close().map_err(|_| "DX12 preview recording failed")?;
            (
                allocator,
                list.cast::<ID3D12CommandList>()
                    .map_err(|_| "DX12 preview list rejected")?,
                views,
            )
        };
        queue.submit([copy.finish()]);
        // SAFETY: same DIRECT queue, private UAV state before/after dispatch.
        // wgpu encodes the UAV -> COPY_SOURCE barrier on the following copy.
        // Retain all native owners through its fence even on mapping timeout.
        unsafe { raw_queue.ExecuteCommandLists(&[Some(list.clone())]) };
        let submission = queue.submit([read]);
        let keep = (
            allocator,
            list,
            self.root.clone(),
            self.pipeline.clone(),
            buffer,
            views,
            source.clone(),
        );
        queue.on_submitted_work_done(move || drop(keep));
        Ok(submission)
    }
}
