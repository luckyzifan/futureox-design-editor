//! Two DX12 display slots per session. The worker is the only producer.
//! A release may arrive on any Electron thread, including after shutdown.
use futureox_design_gpu::SurfaceRenderInfo;
use futureox_design_kernel::native_accel::windows_adapter::SharedRgba;
use std::sync::{Arc, Mutex};

pub enum SharedPixelFormat {
    Rgba,
    Bgra,
}

#[derive(Default)]
struct Slots {
    closing: bool,
    retired: bool,
    idle: Vec<SharedRgba>,
    active: Vec<(u64, SharedRgba)>,
}

#[derive(Clone, Default)]
pub struct SharedSlotReleaser(Arc<Mutex<Slots>>);

impl SharedSlotReleaser {
    pub fn release(&self, id: u64) -> bool {
        let Ok(mut slots) = self.0.lock() else {
            return false;
        };
        let Some(index) = slots.active.iter().position(|(ticket, _)| *ticket == id) else {
            return false;
        };
        let (_, resource) = slots.active.swap_remove(index);
        if !slots.closing {
            slots.idle.push(resource);
        }
        true
    }

    pub fn mark_closing(&self) {
        if let Ok(mut slots) = self.0.lock() {
            slots.closing = true;
            slots.idle.clear();
        }
    }

    pub fn mark_shutdown_complete(&self) {
        if let Ok(mut slots) = self.0.lock() {
            slots.retired = true;
        }
    }

    pub fn can_prune_retired(&self) -> bool {
        self.0
            .lock()
            .is_ok_and(|s| s.retired && s.active.is_empty())
    }

    pub fn clear_all(&self) {
        if let Ok(mut slots) = self.0.lock() {
            slots.idle.clear();
            slots.active.clear();
        }
    }
}

pub struct Presented {
    pub width: u32,
    pub height: u32,
    pub pixel_format: &'static str,
    pub handle_bytes: [u8; 8],
    pub handle_id: u64,
}

pub struct SharedTexturePool {
    releaser: SharedSlotReleaser,
    ticket: u64,
}

type Failure = (String, String);
fn unsupported() -> Failure {
    (
        "SHARED_TEXTURE_UNSUPPORTED".into(),
        "Windows requires an opted-in DX12 RGBA8 preview".into(),
    )
}

impl SharedTexturePool {
    pub fn new() -> (Self, SharedSlotReleaser) {
        let releaser = SharedSlotReleaser::default();
        (
            Self {
                releaser: releaser.clone(),
                ticket: 0,
            },
            releaser,
        )
    }

    pub fn shutdown(&mut self) {
        self.releaser.mark_closing();
    }

    pub fn present(
        &mut self,
        device: &wgpu::Device,
        queue: &wgpu::Queue,
        texture: &wgpu::Texture,
        info: SurfaceRenderInfo,
        format: SharedPixelFormat,
        unpremultiply: bool,
    ) -> Result<(Presented, SharedRgba), Failure> {
        if !crate::dxgi_stub::direct_surface_env_enabled()
            || !matches!(format, SharedPixelFormat::Rgba)
            || unpremultiply
            || info.floating
            || info.has_color_management
            || info.straight_bytes
            || info.software_straight_resolved
            || texture.width() != info.width
            || texture.height() != info.height
            || self.ticket >= (1 << 53) - 1
        {
            return Err(unsupported());
        }
        let size = texture.size();
        let spare = {
            let mut slots = self.releaser.0.lock().map_err(|_| unsupported())?;
            if slots.closing || slots.active.len() >= 2 {
                return Err((
                    "SHARED_TEXTURE_POOL_BUSY".into(),
                    "No available DX12 preview surface".into(),
                ));
            }
            slots.idle.retain(|s| s.size() == size);
            slots.idle.pop()
        };
        let mut slot = spare
            .or_else(|| SharedRgba::new(device, size))
            .ok_or_else(unsupported)?;
        let handle_bytes = slot.copy(device, queue, texture).ok_or_else(unsupported)?;
        self.ticket += 1;
        Ok((
            Presented {
                width: info.width,
                height: info.height,
                pixel_format: "rgba",
                handle_bytes,
                handle_id: self.ticket,
            },
            slot,
        ))
    }

    // Publish only after render_to_surface has checked wgpu's error state.
    pub fn publish(&mut self, (frame, slot): (Presented, SharedRgba)) -> Option<Presented> {
        let mut slots = self.releaser.0.lock().ok()?;
        if slots.closing {
            return None;
        }
        slots.active.push((frame.handle_id, slot));
        Some(frame)
    }
}

#[test]
fn retired_empty_pool_rejects_stale_releases() {
    let (mut pool, release) = SharedTexturePool::new();
    assert!(!release.release(1));
    pool.shutdown();
    assert!(!release.can_prune_retired());
    release.mark_shutdown_complete();
    assert!(release.can_prune_retired());
    assert!(!release.release(1));
}
