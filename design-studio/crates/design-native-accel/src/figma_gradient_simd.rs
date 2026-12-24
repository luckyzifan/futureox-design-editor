//! Safe wrapper for the dense measured-gradient parameter field writer in
//! `csrc/figma_gradient_simd.cpp`. Native callers validate dimensions and
//! allocate the output; wasm32 callers retain the Rust `parameter_grid` path
//! in `design-kernel::figma_gradient`.

/// Write a dense `[t, noise, 0, 0]` field for the measured axis/diagonal
/// linear-gradient directions. Returns `Err` with the same allocation or
/// nonfinite error text the Rust parameter-grid closure used.
#[cfg(not(target_arch = "wasm32"))]
pub fn figma_gradient_dense_field(
    width: usize,
    height: usize,
    direction: u32,
    u_values: &[f32],
    v_values: &[f32],
    x_phases: &[u32],
    y_phases: &[u32],
    table: &[f32],
    table_side: usize,
) -> Result<Vec<f32>, &'static str> {
    if u_values.len() < width
        || v_values.len() < height
        || x_phases.len() < width
        || y_phases.len() < height
        || table.len() < table_side.saturating_mul(table_side)
    {
        return Err("Parameter field size overflow");
    }
    let count = width
        .checked_mul(height)
        .and_then(|pixels| pixels.checked_mul(4))
        .ok_or("Parameter field size overflow")?;
    let mut values = Vec::new();
    values
        .try_reserve_exact(count)
        .map_err(|_| "Parameter field allocation failed")?;
    if count == 0 {
        return Ok(values);
    }
    // SAFETY: all slices meet the kernel's prefix-length contract; `values`
    // has exactly `width * height * 4` writable floats of spare capacity (its
    // length stays zero until the kernel reports success) and the input
    // vectors/tables stay live for the call. Error paths drop the still-empty
    // vector without ever observing unwritten floats.
    let status = unsafe {
        futureox_cpp_simd_figma_gradient_dense_field(
            values.as_mut_ptr(),
            width,
            height,
            direction,
            u_values.as_ptr(),
            v_values.as_ptr(),
            x_phases.as_ptr(),
            y_phases.as_ptr(),
            table.as_ptr(),
            table_side,
        )
    };
    if status != 0 {
        return Err("Nonfinite material parameter");
    }
    // SAFETY: status == 0 certifies the kernel initialized exactly `count`
    // (width * height * 4) floats in spare capacity.
    unsafe {
        values.set_len(count);
    }
    Ok(values)
}

#[cfg(not(target_arch = "wasm32"))]
unsafe extern "C" {
    fn futureox_cpp_simd_figma_gradient_dense_field(
        out_f32x4: *mut f32,
        width: usize,
        height: usize,
        direction: u32,
        u_values: *const f32,
        v_values: *const f32,
        x_phases: *const u32,
        y_phases: *const u32,
        table: *const f32,
        table_side: usize,
    ) -> i32;
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod tests {
    use super::*;

    fn scalar_reference(
        width: usize,
        height: usize,
        direction: u32,
        u_values: &[f32],
        v_values: &[f32],
        x_phases: &[u32],
        y_phases: &[u32],
        table: &[f32],
        table_side: usize,
    ) -> Option<Vec<f32>> {
        let mut out = Vec::with_capacity(width * height * 4);
        for row in 0..height {
            let v = v_values[row];
            for col in 0..width {
                let u = u_values[col];
                let t = match direction {
                    0 => u,
                    1 => (u + v) * 0.5,
                    2 => v,
                    3 => ((1.0 - u) + v) * 0.5,
                    4 => 1.0 - u,
                    5 => ((1.0 - u) + (1.0 - v)) * 0.5,
                    6 => 1.0 - v,
                    _ => (u + (1.0 - v)) * 0.5,
                };
                let noise = table[(y_phases[row] as usize) * table_side + x_phases[col] as usize];
                if !t.is_finite() || !noise.is_finite() {
                    return None;
                }
                out.extend_from_slice(&[t, noise, 0.0, 0.0]);
            }
        }
        Some(out)
    }

    #[test]
    fn dense_gradient_field_matches_scalar_bits_for_all_directions_and_edges() {
        let side = 16usize;
        let table: Vec<f32> = (0..side * side)
            .map(|i| ((i as f32) * 0.0078125 - 0.5) * 0.007843)
            .collect();
        for direction in 0..8u32 {
            for (width, height) in [(0usize, 0usize), (1, 1), (3, 5), (17, 9), (64, 33)] {
                let u_values: Vec<f32> = (0..width)
                    .map(|i| (i as f32 * 0.03125 - 0.25) / 3.0)
                    .collect();
                let v_values: Vec<f32> = (0..height)
                    .map(|i| (i as f32 * 0.0625 + 0.125) / 5.0)
                    .collect();
                let x_phases: Vec<u32> = (0..width).map(|i| (i % side) as u32).collect();
                let y_phases: Vec<u32> = (0..height).map(|i| (i % side) as u32).collect();
                let actual = figma_gradient_dense_field(
                    width, height, direction, &u_values, &v_values, &x_phases, &y_phases, &table,
                    side,
                )
                .unwrap();
                let expected = scalar_reference(
                    width, height, direction, &u_values, &v_values, &x_phases, &y_phases, &table,
                    side,
                )
                .unwrap();
                assert_eq!(actual.len(), expected.len());
                for (i, (a, b)) in actual.iter().zip(expected).enumerate() {
                    assert_eq!(a.to_bits(), b.to_bits(), "direction={direction} index={i}");
                }
            }
        }
    }

    #[test]
    fn dense_gradient_field_rejects_nonfinite_parameter_and_bad_lengths() {
        let table = vec![0.0f32; 4];
        let u = [f32::INFINITY];
        let v = [0.0f32];
        assert_eq!(
            figma_gradient_dense_field(1, 1, 0, &u, &v, &[0], &[0], &table, 2),
            Err("Nonfinite material parameter")
        );
        assert_eq!(
            figma_gradient_dense_field(2, 1, 0, &u, &v, &[0], &[0], &table, 2),
            Err("Parameter field size overflow")
        );
    }
}
