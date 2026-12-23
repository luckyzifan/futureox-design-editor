pub(super) fn fill_rgba8(buffer: &mut [u8], pixel: [u8; 4]) {
    if buffer.len() < 4 {
        return;
    }
    buffer[..4].copy_from_slice(&pixel);
    let mut filled = 4;
    while filled < buffer.len() {
        let n = filled.min(buffer.len() - filled);
        buffer.copy_within(0..n, filled);
        filled += n;
    }
}

/// Copy the overlap of an integer device-pixel camera move.
/// `dx`/`dy` are new_view − old_view. A pixel in the new frame comes from
/// `x - dx` in the old frame when that source is inside the old viewport.
pub fn shift_viewport_bytes(previous: &[u8], width: u32, height: u32, dx: i32, dy: i32) -> Vec<u8> {
    let w = width as i32;
    let h = height as i32;
    let stride = width as usize * 4;
    let mut out = vec![0u8; stride * height as usize];
    let dest_x0 = dx.max(0);
    let dest_x1 = (w + dx).min(w);
    let dest_y0 = dy.max(0);
    let dest_y1 = (h + dy).min(h);
    if dest_x1 <= dest_x0 || dest_y1 <= dest_y0 {
        return out;
    }
    let row_bytes = (dest_x1 - dest_x0) as usize * 4;
    for y in dest_y0..dest_y1 {
        let src_y = y - dy;
        let src_x = dest_x0 - dx;
        let dst = y as usize * stride + dest_x0 as usize * 4;
        let src = src_y as usize * stride + src_x as usize * 4;
        out[dst..dst + row_bytes].copy_from_slice(&previous[src..src + row_bytes]);
    }
    out
}

/// Same rows bytes as [`shift_viewport_bytes`], moved inside the frame's
/// existing allocation. Overlapping rows are copied with `memmove` in the
/// direction whose source row has not been overwritten yet, and the exposed
/// margins are zeroed exactly like the allocating form. Returns `false`
/// (frame untouched) when the storage cannot describe `width`×`height`.
pub fn shift_viewport_bytes_in_place(
    frame: &mut [u8],
    width: u32,
    height: u32,
    dx: i32,
    dy: i32,
) -> bool {
    let Some(len) = (width as usize)
        .checked_mul(4)
        .and_then(|stride| stride.checked_mul(height as usize))
    else {
        return false;
    };
    if frame.len() != len {
        return false;
    }
    let w = width as i32;
    let h = height as i32;
    let stride = width as usize * 4;
    let dest_x0 = dx.max(0);
    let dest_x1 = (w + dx).min(w);
    let dest_y0 = dy.max(0);
    let dest_y1 = (h + dy).min(h);
    if dest_x1 <= dest_x0 || dest_y1 <= dest_y0 {
        frame.fill(0);
        return true;
    }
    let row_bytes = (dest_x1 - dest_x0) as usize * 4;
    let src_x = dest_x0 - dx;
    // dy > 0 reads lower rows, so write from the bottom up; dy < 0 reads
    // higher rows, so write from the top down. Each source row is then read
    // before it can be overwritten.
    let copy_row = |frame: &mut [u8], y: i32| {
        let src_y = y - dy;
        let dst = y as usize * stride + dest_x0 as usize * 4;
        let src = src_y as usize * stride + src_x as usize * 4;
        if dst != src {
            frame.copy_within(src..src + row_bytes, dst);
        }
    };
    if dy > 0 {
        for y in (dest_y0..dest_y1).rev() {
            copy_row(frame, y);
        }
    } else {
        for y in dest_y0..dest_y1 {
            copy_row(frame, y);
        }
    }
    // Zero every byte the shift does not overwrite: full rows outside the
    // moved band, and the horizontal margins inside it.
    for y in 0..h {
        let base = y as usize * stride;
        if y < dest_y0 || y >= dest_y1 {
            frame[base..base + stride].fill(0);
            continue;
        }
        frame[base..base + dest_x0 as usize * 4].fill(0);
        frame[base + dest_x1 as usize * 4..base + stride].fill(0);
    }
    true
}

pub(super) fn copy_packed_rect(
    frame: &mut [u8],
    frame_w: u32,
    x: u32,
    y: u32,
    w: u32,
    h: u32,
    packed: &[u8],
) -> bool {
    if w == 0 || h == 0 || packed.len() != w as usize * h as usize * 4 {
        return false;
    }
    let stride = frame_w as usize * 4;
    if x as usize * 4 + w as usize * 4 > stride || y as usize + h as usize > frame.len() / stride {
        return false;
    }
    for row in 0..h as usize {
        let dst = (y as usize + row) * stride + x as usize * 4;
        let src = row * w as usize * 4;
        frame[dst..dst + w as usize * 4].copy_from_slice(&packed[src..src + w as usize * 4]);
    }
    true
}

/// Device rectangles that an integer pan must raster again: the newly
/// exposed strip, plus `halo` pixels into the overlap so viewport-edge
/// coverage and effect support are not reused from the clipped previous frame.
pub fn pan_repaint_rects(
    width: u32,
    height: u32,
    dx: i32,
    dy: i32,
    halo: i32,
) -> Vec<(u32, u32, u32, u32)> {
    let w = width as i32;
    let h = height as i32;
    let mut rects = Vec::new();
    let mut push = |x0: i32, y0: i32, x1: i32, y1: i32| {
        let x0 = x0.clamp(0, w);
        let x1 = x1.clamp(0, w);
        let y0 = y0.clamp(0, h);
        let y1 = y1.clamp(0, h);
        if x1 > x0 && y1 > y0 {
            rects.push((x0 as u32, y0 as u32, (x1 - x0) as u32, (y1 - y0) as u32));
        }
    };
    if dx > 0 {
        push(0, 0, dx + halo, h);
    } else if dx < 0 {
        push(w + dx - halo, 0, w, h);
    }
    if dy > 0 {
        push(0, 0, w, dy + halo);
    } else if dy < 0 {
        push(0, h + dy - halo, w, h);
    }
    rects
}
