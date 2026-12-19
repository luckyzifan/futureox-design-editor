use super::*;
use serde_json::json;

fn stripes(width: usize, height: usize) -> Surface {
    let mut surface = Surface::new(Rect::new(0, 0, width as u32, height as u32)).unwrap();
    for y in 0..height {
        for x in 0..width {
            surface.pixels[y * width + x] = Pixel(if x / 6 % 2 == 0 {
                [0.1, 0.25, 0.8, 1.]
            } else {
                [0.9, 0.85, 0.1, 1.]
            });
        }
    }
    surface
}

/// Separable variable Gaussian evaluated directly. It is an independent
/// 2D kernel at every pixel, not the three/four box stack under test.
fn gaussian_oracle(source: &Surface, params: &GradientBlurParameters, sigma: f64) -> Vec<[f32; 4]> {
    let [w, h] = [source.rect.w as usize, source.rect.h as usize];
    let field = Field::new(params, Transform::default(), source.rect).unwrap();
    let mut out = vec![[0.; 4]; w * h];
    for y in 0..h {
        for x in 0..w {
            let local = sigma as f32 * field.strength(x as f32 + 0.5, y as f32 + 0.5);
            let reach = (3. * local).ceil() as i32;
            let mut sum = [0f64; 4];
            let mut mass = 0f64;
            for dy in -reach..=reach {
                for dx in -reach..=reach {
                    let weight =
                        (-0.5 * (f64::from(dx * dx + dy * dy)) / f64::from(local).powi(2)).exp();
                    if weight < 1e-12 {
                        continue;
                    }
                    let sx = (x as i32 + dx).clamp(0, w as i32 - 1) as usize;
                    let sy = (y as i32 + dy).clamp(0, h as i32 - 1) as usize;
                    let pixel = source.pixels[sy * w + sx].0;
                    for c in 0..4 {
                        sum[c] += f64::from(pixel[c]) * weight;
                    }
                    mass += weight;
                }
            }
            out[y * w + x] = sum.map(|value| (value / mass) as f32);
        }
    }
    out
}

fn error(actual: &Surface, expected: &[[f32; 4]], radius: i32) -> (f64, i32, f64) {
    let w = actual.rect.w as usize;
    let [x0, y0] = [radius as usize, radius as usize];
    let [x1, y1] = [
        w - radius as usize,
        actual.rect.h as usize - radius as usize,
    ];
    let (mut sum, mut max, mut count) = (0f64, 0i32, 0usize);
    for y in y0..y1 {
        for x in x0..x1 {
            let i = y * w + x;
            for c in 0..4 {
                let delta = ((actual.pixels[i].0[c] - expected[i][c]).abs() * 255.).round() as i32;
                sum += f64::from(delta);
                max = max.max(delta);
                count += 1;
            }
        }
    }
    (sum / count as f64, max, sum / count as f64)
}

#[test]
fn radial_and_multi_stop_kernels_gain_from_a_fourth_box() {
    let source = stripes(192, 144);
    let params: GradientBlurParameters = serde_json::from_value(json!({
        "start":[96.,72.],"end":[192.,72.],"startCount":1,"endCount":1,"smooth":true,
        "sketch":{"shape":"radial","ellipse":1.5,"stops":[
            {"offset":0.,"strength":0.6},{"offset":0.4,"strength":1.},{"offset":1.,"strength":0.7}
        ]}
    }))
    .unwrap();
    let sigma = 12.;
    let expected = gaussian_oracle(&source, &params, sigma);
    let mut results = Vec::new();
    for boxes in [3, 4] {
        let filtered = apply_with_boxes(
            source.try_clone().unwrap(),
            &params,
            Transform::default(),
            Point::default(),
            sigma,
            true,
            false,
            false,
            Some(boxes),
            None,
            false,
        )
        .unwrap();
        let (mean, max, _) = error(&filtered, &expected, (3. * sigma).ceil() as i32 + 1);
        println!("KERNEL\tradial\tboxes={boxes}\tmean={mean:.3}\tmax={max}");
        results.push((boxes, mean, max));
    }
    let three = results.iter().find(|r| r.0 == 3).unwrap();
    let four = results.iter().find(|r| r.0 == 4).unwrap();
    assert!(
        four.1 < three.1,
        "four-box mean {four:?} must beat three-box {three:?}"
    );
    assert!(
        four.2 <= three.2,
        "four-box max {four:?} must not exceed three-box {three:?}"
    );
    assert_eq!(scheduled_boxes(&params, sigma), 4);
}

fn pixel_gap(
    actual: &Surface,
    expected: &[[f32; 4]],
    field: &Field,
    sigma: f32,
    inset: usize,
) -> (f64, i32, usize) {
    let w = actual.rect.w as usize;
    let h = actual.rect.h as usize;
    let mut sum = 0f64;
    let mut max = 0i32;
    let mut over16 = 0usize;
    let mut count = 0usize;
    for y in inset..h.saturating_sub(inset) {
        for x in inset..w.saturating_sub(inset) {
            // The backdrop sharp fade is a separate Sketch calibration.
            // Score the radius gather above that fade.
            let local = sigma * field.strength(x as f32 + 0.5, y as f32 + 0.5);
            if local < 2. {
                continue;
            }
            let i = y * w + x;
            let mut pixel = 0i32;
            for c in 0..4 {
                let delta = ((actual.pixels[i].0[c] - expected[i][c]).abs() * 255.).round() as i32;
                pixel = pixel.max(delta);
            }
            sum += f64::from(pixel);
            max = max.max(pixel);
            over16 += usize::from(pixel > 16);
            count += 1;
        }
    }
    assert!(
        count > 0,
        "the steep interior has no samples above the sharp fade"
    );
    (sum / count as f64, max, over16)
}

#[test]
fn repeated_plate_lines_match_independent_fir_gathers() {
    for clamp in [false, true] {
        for byte in [false, true] {
            let mut source = stripes(18, 13);
            source.pixels[4 * 18 + 5].0[1] = 0.25_f32.next_up();
            source.pixels[8 * 18 + 7].0[2] = -0.125;
            let mut actual = source.new_like(source.rect).unwrap();
            let mut scratch = PlateScratch {
                prefix: vec![],
                original: vec![[0.; 4]; 18],
            };
            blur_uniform_plate(&source, &mut actual, &mut scratch, 2.75, clamp, byte).unwrap();
            let filter = plate_filter(2.75, clamp);
            let weights = &filter[2..];
            for horizontal in [true, false] {
                let mut expected = source.new_like(source.rect).unwrap();
                let sample = |x: i32, y: i32| {
                    if clamp {
                        source.at(x.clamp(0, 17), y.clamp(0, 12))
                    } else {
                        source.at(x, y)
                    }
                };
                for (idx, dst) in expected.pixels.iter_mut().enumerate() {
                    let x = (idx % 18) as i32;
                    let y = (idx / 18) as i32;
                    let mut sum = sample(x, y).0.map(|v| v * weights[0]);
                    for (d, &weight) in weights.iter().enumerate().skip(1) {
                        let (dx, dy) = if horizontal {
                            (d as i32, 0)
                        } else {
                            (0, d as i32)
                        };
                        let a = sample(x - dx, y - dy);
                        let b = sample(x + dx, y + dy);
                        for c in 0..4 {
                            sum[c] += (a.0[c] + b.0[c]) * weight;
                        }
                    }
                    *dst = Pixel(sum);
                }
                if byte {
                    expected.quantize_rgba8();
                }
                source = expected;
            }
            for (a, b) in actual.pixels.iter().zip(&source.pixels) {
                assert_eq!(a.0.map(f32::to_bits), b.0.map(f32::to_bits));
            }
        }
    }
}

#[test]
fn steep_radial_plates_shrink_the_gaussian_residual() {
    let source = stripes(120, 90);
    let mut params = ramp(
        "radial",
        0.5,
        &[[0., 0.], [0.35, 1.], [0.7, 0.15], [1., 0.8]],
    );
    params.start = [60., 45.];
    params.end = [108., 45.];
    let sigma = 8.;
    let expected = gaussian_oracle(&source, &params, sigma);
    let field = Field::new(&params, Transform::default(), source.rect).unwrap();
    let inset = (3. * sigma).ceil() as usize + 1;
    let separable = apply_with_boxes(
        source.try_clone().unwrap(),
        &params,
        Transform::default(),
        Point::default(),
        sigma,
        true,
        false,
        false,
        Some(4),
        None,
        false,
    )
    .unwrap();
    let started = std::time::Instant::now();
    let production = apply(
        source.try_clone().unwrap(),
        &params,
        Transform::default(),
        Point::default(),
        sigma / std::f64::consts::SQRT_2,
        true,
        false,
        false,
    )
    .unwrap();
    let plate_time = started.elapsed();
    let separable_started = std::time::Instant::now();
    let _again = apply_with_boxes(
        source,
        &params,
        Transform::default(),
        Point::default(),
        sigma,
        true,
        false,
        false,
        Some(4),
        None,
        false,
    )
    .unwrap();
    let separable_time = separable_started.elapsed();
    let plates = pixel_gap(&production, &expected, &field, sigma as f32, inset);
    let stack = pixel_gap(&separable, &expected, &field, sigma as f32, inset);
    println!(
        "STEEP\tplates mean={:.3} max={} over16={} time={plate_time:?}\tstack mean={:.3} max={} over16={} time={separable_time:?}",
        plates.0, plates.1, plates.2, stack.0, stack.1, stack.2
    );
    assert!(
        plates.2 < stack.2,
        "plates {plates:?} must cut stack over16 {stack:?}"
    );
    assert!(
        plates.1 <= stack.1,
        "plates max {plates:?} must not exceed stack {stack:?}"
    );
    assert!(
        plates.0 < stack.0,
        "plates mean {plates:?} must beat stack {stack:?}"
    );
    assert!(
        plate_time.as_secs_f64() < separable_time.as_secs_f64() * 4.
            || plate_time.as_millis() < 2_000,
        "plate gather {plate_time:?} regressed past 4× the stack {separable_time:?}"
    );
    let wide = stripes(256, 192);
    let mut wide_params = params.clone();
    wide_params.start = [128., 96.];
    wide_params.end = [230., 96.];
    let wide_plate = std::time::Instant::now();
    let _wide_plate = apply(
        wide.try_clone().unwrap(),
        &wide_params,
        Transform::default(),
        Point::default(),
        sigma / std::f64::consts::SQRT_2,
        true,
        false,
        false,
    )
    .unwrap();
    let wide_plate = wide_plate.elapsed();
    let wide_stack = std::time::Instant::now();
    let _wide_stack = apply_with_boxes(
        wide,
        &wide_params,
        Transform::default(),
        Point::default(),
        sigma,
        true,
        false,
        false,
        Some(4),
        None,
        false,
    )
    .unwrap();
    let wide_stack = wide_stack.elapsed();
    println!(
        "STEEP256\tplates={wide_plate:?}\tstack={wide_stack:?}\tratio={:.2}",
        wide_plate.as_secs_f64() / wide_stack.as_secs_f64()
    );
    assert!(
        wide_plate.as_secs_f64() < wide_stack.as_secs_f64() * 4.,
        "256×192 plate gather {wide_plate:?} regressed past 4× the stack {wide_stack:?}"
    );
}

fn ramp(shape: &str, ellipse: f64, stops: &[[f64; 2]]) -> GradientBlurParameters {
    let stops = stops
        .iter()
        .map(|stop| json!({"offset": stop[0], "strength": stop[1]}))
        .collect::<Vec<_>>();
    serde_json::from_value(json!({
        "start":[0., 24.], "end":[192., 24.], "startCount":1, "endCount":1, "smooth":true,
        "sketch":{"shape": shape, "ellipse": ellipse, "stops": stops}
    }))
    .unwrap()
}

#[test]
fn a_sharp_stop_does_not_change_the_strong_plateau() {
    let varying = ramp("linear", 0., &[[0., 1.], [0.7, 1.], [1., 0.]]);
    let constant = ramp("linear", 0., &[[0., 1.], [1., 1.]]);
    let source = stripes(192, 48);
    let actual = apply(
        source.try_clone().unwrap(),
        &varying,
        Transform::default(),
        Point::default(),
        12.,
        true,
        false,
        false,
    )
    .unwrap();
    let full = apply(
        source.try_clone().unwrap(),
        &constant,
        Transform::default(),
        Point::default(),
        12.,
        true,
        false,
        false,
    )
    .unwrap();
    for y in 0..48 {
        for x in 0..130 {
            assert_eq!(actual.at(x, y), full.at(x, y), "{x},{y}");
        }
    }
    assert_eq!(actual.at(191, 24), source.at(191, 24));
}

#[test]
fn native_step_uses_log_radius_and_preserves_the_stage_limit() {
    let layers = plate_sigmas(4., false);
    assert_eq!(layers, [0., 1.5, 3., 6.]);
    let weights = plate_filter(6., false);
    let sum = weights[2] + 2. * weights[3..].iter().sum::<f32>();
    assert!((sum - 1.).abs() < 1e-6);
    let high = plate_filter(512., true);
    assert!(high[0] <= 512.);
    assert_eq!(high[1], 8.);
    assert!(plate_filter(513., true).is_empty());

    // Sketch 2026.3.1 (234013), 384×192 black/white vertical step,
    // constant strength one, layer radius 4. Positions are device pixels.
    let mut step = Surface::new(Rect::new(0, 0, 384, 128)).unwrap();
    for y in 0..128 {
        for x in 0..384 {
            let v = if x < 192 { 0. } else { 1. };
            let i = step.rect.index(x, y).unwrap();
            step.pixels[i] = Pixel([v, v, v, 1.]);
        }
    }
    let constant = ramp("linear", 0., &[[0., 1.], [1., 1.]]);
    let result = apply(
        step,
        &constant,
        Transform::default(),
        Point::default(),
        4.,
        false,
        false,
        false,
    )
    .unwrap();
    for (x, expected) in [
        (177, 1),
        (179, 2),
        (181, 4),
        (183, 9),
        (185, 19),
        (187, 36),
        (189, 66),
        (191, 114),
    ] {
        let actual = (result.at(x, 64).0[0] * 255.).round() as i32;
        assert!(
            (actual - expected).abs() <= 8,
            "x={x}, {actual} vs {expected}"
        );
    }
}

#[test]
fn clipped_stop_span_moves_linear_and_radial_handles() {
    for shape in ["linear", "radial"] {
        let mut original = ramp(shape, 0.55, &[[0.2, 0.03], [0.5, 1.], [0.8, 0.35]]);
        original.start = [32., 32.];
        original.end = [132., 82.];
        let mut canonical = ramp(
            shape,
            0.55,
            &[[0., 0.03], [0.2, 0.03], [0.5, 1.], [0.8, 0.35], [1., 0.35]],
        );
        canonical.start = [52., 42.];
        canonical.end = [112., 72.];
        let rect = Rect::new(0, 0, 192, 144);
        let a = Field::new(&original, Transform::default(), rect).unwrap();
        let b = Field::new(&canonical, Transform::default(), rect).unwrap();
        for y in (0..144).step_by(7) {
            for x in (0..192).step_by(9) {
                assert_eq!(
                    a.strength(x as f32, y as f32),
                    b.strength(x as f32, y as f32)
                );
            }
        }
    }
}

#[test]
fn ellipse_zero_is_a_circle_and_a_ratio_scales_the_perpendicular_radius() {
    let circle = |ellipse: f64| {
        let params = ramp("radial", ellipse, &[[0., 0.], [1., 1.]]);
        // Center the disk on (96, 24) with a 48px primary radius.
        let mut params = params;
        params.start = [96., 24.];
        params.end = [144., 24.];
        Field::new(&params, Transform::default(), Rect::new(0, 0, 192, 48)).unwrap()
    };
    let round = circle(0.);
    let explicit = circle(1.);
    for point in [[96.5, 24.5], [144.5, 24.5], [96.5, 48.5], [120.5, 36.5]] {
        let a = round.strength(point[0], point[1]);
        let b = explicit.strength(point[0], point[1]);
        assert!(
            (a - b).abs() < 1e-5,
            "ellipse 0 must match a circle at {point:?}: {a} {b}"
        );
    }
    // Primary radius 48. Ratio 0.5 puts position 1 at 24px on the cross axis.
    let flat = circle(0.5);
    assert!(
        flat.strength(96., 24.) < 1e-5,
        "the center stays at the first stop"
    );
    assert!(
        (flat.strength(144., 24.) - 1.).abs() < 1e-4,
        "the primary end is position 1"
    );
    assert!(
        (flat.strength(96., 48.) - 1.).abs() < 1e-4,
        "half the primary radius is the flat edge"
    );
    assert!(
        (flat.strength(96., 36.) - 0.5).abs() < 1e-4,
        "the halfway cross sample is position 0.5"
    );
}

#[test]
fn the_radius_field_is_sampled_at_pixel_centers() {
    let params = ramp("linear", 0., &[[0., 0.], [1., 1.]]);
    let field = Field::new(&params, Transform::default(), Rect::new(0, 0, 192, 48)).unwrap();
    // from x=0 to x=192. A corner sample is 0; the first pixel center is 0.5/192.
    assert!(field.strength(0., 24.5) < 1e-6);
    assert!((field.strength(0.5, 24.5) - 0.5 / 192.).abs() < 1e-5);
}

#[test]
fn four_box_capture_reaches_past_the_three_sigma_pad() {
    let effect: crate::scene::Effect = serde_json::from_value(json!({
        "kind":"background-blur","color":"#000000","radius":16,"sketchBackdrop":true,
        "gradientBlur":{
            "start":[96.,72.],"end":[192.,72.],"startCount":1,"endCount":1,"smooth":true,
            "sketch":{"shape":"radial","ellipse":0.65,"stops":[
                {"offset":0,"strength":0},{"offset":0.4,"strength":1},{"offset":1,"strength":0.2}
            ]}
        }
    }))
    .unwrap();
    let sigma = effect.sketch_backdrop_sigma(1.);
    let reach = read_reach(effect.sketch_ramp().unwrap(), sigma);
    let old = 3. * sigma + 3.;
    assert!(
        f64::from(reach) + 3. > old,
        "reach {reach} sigma {sigma} still fits the old pad {old}"
    );
    assert!(effect.backdrop_outset(1.) >= f64::from(reach) + 3.);
    assert!(effect.backdrop_outset(1.) > old);
    let linear = ramp("linear", 0., &[[0., 0.], [1., 1.]]);
    let mut uniform = effect.clone();
    uniform.gradient_blur = Some(linear);
    let uniform_sigma = uniform.sketch_backdrop_sigma(1.);
    assert_eq!(uniform.backdrop_outset(1.), 4. * 24. + 3.);
    assert_eq!(
        scheduled_boxes(uniform.gradient_blur.as_ref().unwrap(), uniform_sigma),
        3
    );
}

#[test]
fn steep_radial_plates_are_invariant_across_arbitrary_crops() {
    let [w, h] = [192usize, 160usize];
    let mut full_source = Surface::new(Rect::new(0, 0, w as u32, h as u32)).unwrap();
    for y in 0..h {
        for x in 0..w {
            full_source.pixels[y * w + x] = Pixel([
                ((x * 17 + y * 5) % 251) as f32 / 250.,
                ((x * 3 + y * 29) % 241) as f32 / 240.,
                (((x ^ y) * 11) % 239) as f32 / 238.,
                if (x + y * 2) % 7 == 0 { 0.45 } else { 1. },
            ]);
        }
    }
    let mut params = ramp(
        "radial",
        0.55,
        &[[0., 0.], [0.32, 1.], [0.68, 0.12], [1., 0.85]],
    );
    params.start = [91., 77.];
    params.end = [143., 77.];
    let sigma = 8.5;
    let reach = plate_read_reach(&params, sigma, false) + 3;
    let (sin, cos) = 19_f64.to_radians().sin_cos();
    let matrix = Transform([cos, sin, -sin, cos, 12., -6.]);
    let full = apply(
        full_source.try_clone().unwrap(),
        &params,
        matrix,
        Point::default(),
        sigma,
        false,
        true,
        true,
    )
    .unwrap();
    let mut interior = false;
    let mut source_edge = false;
    for crop in [
        Rect::new(43, 41, 41, 31),
        Rect::new(67, 53, 19, 23),
        Rect::new(83, 47, 53, 47),
    ] {
        let capture_rect = crop.expand(reach).intersect(full_source.rect);
        if capture_rect == crop.expand(reach) {
            interior = true;
        } else {
            source_edge = true;
        }
        let mut sub_source = Surface::new(capture_rect).unwrap();
        for y in capture_rect.y..capture_rect.bottom() {
            for x in capture_rect.x..capture_rect.right() {
                let idx = sub_source.rect.index(x, y).unwrap();
                sub_source.pixels[idx] = full_source.at(x, y);
            }
        }
        let filtered = apply(
            sub_source,
            &params,
            matrix,
            Point::default(),
            sigma,
            false,
            true,
            true,
        )
        .unwrap();
        assert_eq!(
            filtered.rgba8(crop),
            full.rgba8(crop),
            "crop {crop:?} diverged from full progressive radial render"
        );
    }
    assert!(
        interior && source_edge,
        "exercise both an interior halo and the true source edge"
    );
    let shift = [143i32, -89i32];
    let mut shifted_source = Surface::new(Rect::new(
        full_source.rect.x - shift[0],
        full_source.rect.y - shift[1],
        full_source.rect.w,
        full_source.rect.h,
    ))
    .unwrap();
    shifted_source.pixels.copy_from_slice(&full_source.pixels);
    let shifted = apply(
        shifted_source,
        &params,
        matrix,
        Point::new(f64::from(shift[0]), f64::from(shift[1])),
        sigma,
        false,
        true,
        true,
    )
    .unwrap();
    assert_eq!(shifted.pixels, full.pixels);
}

#[test]
fn rotated_local_capture_rect_keeps_integer_extents_and_crop_invariance() {
    for (angle_deg, scale) in [(22_f64, 1_f64), (22., 2.), (-17., 1.), (-17., 2.)] {
        let (sin, cos) = angle_deg.to_radians().sin_cos();
        let matrix = Transform([
            scale * cos,
            scale * sin,
            -scale * sin,
            scale * cos,
            38.4 * scale,
            -11.2 * scale,
        ]);
        let inverse = matrix.inverse().unwrap();
        let size = [144., 92.];
        let full = rotated_local_capture_rect(
            matrix,
            inverse,
            size,
            Rect::new(-512, -512, 2048, 2048),
            24,
        )
        .unwrap();
        assert_eq!(
            (full.x, full.y, full.w, full.h),
            (0, 0, (144. * scale) as u32, (92. * scale) as u32),
            "angle={angle_deg} scale={scale} must not round hypot noise up by 1px"
        );
    }

    let doc: crate::scene::Document = serde_json::from_value(json!({
        "schemaVersion": 19,
        "id": "d",
        "name": "rot-local",
        "pages": [{"id": "p", "name": "p", "children": ["lens"], "background": "#ffffff"}],
        "nodes": {
            "lens": {
                "id": "lens",
                "kind": "rectangle",
                "width": 240,
                "height": 160,
                "transform": [
                    22_f64.to_radians().cos(),
                    22_f64.to_radians().sin(),
                    -22_f64.to_radians().sin(),
                    22_f64.to_radians().cos(),
                    52.37,
                    14.63
                ],
                "effects": [{
                    "kind": "background-blur",
                    "radius": 6,
                    "color": "#000000",
                    "sketchBackdrop": true,
                    "gradientBlur": {
                        "start": [0., 80.],
                        "end": [240., 80.],
                        "startCount": 0,
                        "endCount": 1,
                        "smooth": true,
                        "sketch": {
                            "shape": "linear",
                            "ellipse": 0.,
                            "stops": [
                                {"offset": 0., "strength": 0.},
                                {"offset": 0.45, "strength": 0.35},
                                {"offset": 1., "strength": 1.}
                            ]
                        }
                    }
                }]
            }
        }
    }))
    .unwrap();
    let node = &doc.nodes["lens"];
    let fx = node.backdrop_effect().unwrap();
    let ramp = fx.sketch_ramp().unwrap();
    let sigma = fx.sketch_backdrop_sigma(1.);
    let reach = read_reach(ramp, sigma);
    let rot = RotatedBackdrop::for_node(&doc, node, fx, node.transform).unwrap();

    let mut world = Surface::new(Rect::new(0, 0, 320, 260)).unwrap();
    for y in 0..260i32 {
        for x in 0..320i32 {
            let idx = world.rect.index(x, y).unwrap();
            world.pixels[idx] = if (x / 16) % 2 == 0 {
                Pixel([0.92, 0.16, 0.28, 1.])
            } else {
                Pixel([0.12, 0.42, 0.90, 1.])
            };
        }
    }

    let full_out = Rect::new(0, 0, 320, 260);
    let full_local = rot.local_capture_rect(full_out, reach).unwrap();
    assert_eq!(full_local, Rect::new(0, 0, 240, 160));
    let mut full_cap = Surface::new(full_local).unwrap();
    for iy in full_local.y..full_local.bottom() {
        for ix in full_local.x..full_local.right() {
            let idx = full_cap.rect.index(ix, iy).unwrap();
            full_cap.pixels[idx] = rot.sample_world(ix, iy, &world);
        }
    }
    let full_filtered = apply(
        full_cap,
        ramp,
        rot.local_matrix(),
        Point::default(),
        sigma,
        true,
        false,
        false,
    )
    .unwrap();

    // Near the x_local = 0 edge where strength == 0, an interior pixel over the middle of a
    // 16px world stripe must preserve the crisp stripe color without fractional AABB smear.
    let sharp_world = node.transform.point(Point::new(1.5, 80.));
    let sharp_px = Point::new(sharp_world.x.floor() + 0.5, sharp_world.y.floor() + 0.5);
    let expected_stripe = world.sample_linear(sharp_px.x, sharp_px.y);
    let actual_sharp = rot.sample_local(sharp_px, &full_filtered);
    for c in 0..4 {
        assert!(
            (actual_sharp.0[c] - expected_stripe.0[c]).abs() < 1e-4,
            "zero-strength rotated edge smeared channel {c}: got {:?} vs {:?}",
            actual_sharp.0,
            expected_stripe.0
        );
    }

    // Cropped local windows (both clamped lens-edge and interior) must reconstruct identically.
    for crop in [
        Rect::new(16, 20, 36, 32),
        Rect::new(112, 88, 36, 32),
        Rect::new(210, 164, 40, 36),
    ] {
        let local_rect = rot.local_capture_rect(crop, reach).unwrap();
        assert!(
            local_rect.w < full_local.w && local_rect.h < full_local.h,
            "crop {crop:?} did not narrow local_rect {local_rect:?} inside {full_local:?} (reach={reach})"
        );
        let mut sub_cap = Surface::new(local_rect).unwrap();
        for iy in local_rect.y..local_rect.bottom() {
            for ix in local_rect.x..local_rect.right() {
                let idx = sub_cap.rect.index(ix, iy).unwrap();
                sub_cap.pixels[idx] = rot.sample_world(ix, iy, &world);
            }
        }
        let sub_filtered = apply(
            sub_cap,
            ramp,
            rot.local_matrix(),
            Point::default(),
            sigma,
            true,
            false,
            false,
        )
        .unwrap();
        for py in crop.y..crop.bottom() {
            for px in crop.x..crop.right() {
                let p = Point::new(f64::from(px) + 0.5, f64::from(py) + 0.5);
                let a = rot.sample_local(p, &sub_filtered);
                let b = rot.sample_local(p, &full_filtered);
                assert_eq!(a, b, "crop {crop:?} diverged at ({px}, {py})");
            }
        }
    }
}

#[test]
fn clipped_backdrop_base_applies_color_controls_and_clamps_sdr_channels() {
    let make_doc = |saturation: f64, clip: bool| -> crate::scene::Document {
        let (sin, cos) = 22_f64.to_radians().sin_cos();
        serde_json::from_value(json!({
            "schemaVersion": 19,
            "id": "d",
            "name": "clipped-base",
            "pages": [{"id": "p", "name": "p", "children": ["board"], "background": "#ffffff"}],
            "nodes": {
                "board": {
                    "id": "board",
                    "kind": "frame",
                    "width": 192,
                    "height": 144,
                    "clip": clip,
                    "fills": [{"kind": "solid", "color": "#f59e0b"}],
                    "children": ["lens"]
                },
                "lens": {
                    "id": "lens",
                    "kind": "rectangle",
                    "width": 160,
                    "height": 110,
                    "transform": [cos, sin, -sin, cos, 34., -12.],
                    "effects": [{
                        "kind": "background-blur",
                        "radius": 14,
                        "color": "#000000",
                        "sketchBackdrop": true,
                        "colorControls": {
                            "brightness": 0.,
                            "contrast": 1.,
                            "saturation": saturation,
                            "hue": 0.
                        },
                        "gradientBlur": {
                            "start": [0., 55.],
                            "end": [160., 55.],
                            "startCount": 0,
                            "endCount": 1,
                            "smooth": true,
                            "sketch": {
                                "shape": "linear",
                                "ellipse": 0.,
                                "stops": [{"offset": 0., "strength": 0.}, {"offset": 1., "strength": 1.}]
                            }
                        }
                    }]
                }
            }
        }))
        .unwrap()
    };

    let raw_doc = make_doc(1.0, true);
    let raw =
        clipped_backdrop_base(&raw_doc, &raw_doc.nodes["board"], &raw_doc.nodes["lens"]).unwrap();
    let gray_doc = make_doc(0.0, true);
    let gray = clipped_backdrop_base(&gray_doc, &gray_doc.nodes["board"], &gray_doc.nodes["lens"])
        .unwrap();
    assert!(
        raw.0[0] - raw.0[2] > 0.7,
        "identity saturation keeps amber chroma: {raw:?}"
    );
    assert!(
        (gray.0[0] - gray.0[1]).abs() < 1e-5 && (gray.0[1] - gray.0[2]).abs() < 1e-5,
        "zero saturation must desaturate clipped artboard base: {gray:?}"
    );

    let super_doc = make_doc(2.2, true);
    let clamped = clipped_backdrop_base(
        &super_doc,
        &super_doc.nodes["board"],
        &super_doc.nodes["lens"],
    )
    .unwrap();
    assert_eq!(clamped.0[0], 1.0, "super-saturated red clamps to 1.0");
    assert_eq!(
        clamped.0[2], 0.0,
        "super-saturated negative blue clamps to 0.0"
    );
    assert_eq!(clamped.0[3], 1.0);

    let unclipped = make_doc(0.3, false);
    assert!(
        clipped_backdrop_base(
            &unclipped,
            &unclipped.nodes["board"],
            &unclipped.nodes["lens"]
        )
        .is_none()
    );
}

#[test]
fn lowest_plate_linear_ramp_and_rotated_local_vector_capture_preserve_seam_order() {
    // 1. Lowest [lo, level_1] interval uses lo = level_1 * (0.7 / 1.5) linear blending
    //    so local_sigma ~= 0.74 * level_1 next to a zero stop does not over-blur.
    let mut step = Surface::new(Rect::new(0, 0, 64, 16)).unwrap();
    for y in 0..16 {
        for x in 0..64 {
            let idx = step.rect.index(x, y).unwrap();
            step.pixels[idx] = if x < 32 {
                Pixel([0.1, 0.25, 0.8, 1.])
            } else {
                Pixel([0.92, 0.82, 0.12, 1.])
            };
        }
    }
    let level_1 = 1.5 / std::f32::consts::SQRT_2;
    let lo = level_1 * (0.7 / 1.5);
    let below_lo = apply(
        step.try_clone().unwrap(),
        &ramp("linear", 0., &[[0., 1.], [1., 1.]]),
        Transform::default(),
        Point::default(),
        f64::from(lo * 0.95),
        true,
        false,
        false,
    )
    .unwrap();
    assert_eq!(
        below_lo.at(31, 8),
        step.at(31, 8),
        "sigma <= lo must remain sharp"
    );

    let full_l1 = apply(
        step.try_clone().unwrap(),
        &ramp("linear", 0., &[[0., 1.], [1., 1.]]),
        Transform::default(),
        Point::default(),
        f64::from(level_1),
        true,
        false,
        false,
    )
    .unwrap();
    let mid_sigma = 0.74 * level_1;
    let mid_out = apply(
        step.try_clone().unwrap(),
        &ramp("linear", 0., &[[0., 1.], [1., 1.]]),
        Transform::default(),
        Point::default(),
        f64::from(mid_sigma),
        true,
        false,
        false,
    )
    .unwrap();
    let sharp_px = step.at(31, 8).0[0];
    let plate_px = full_l1.at(31, 8).0[0];
    let actual_t = (mid_out.at(31, 8).0[0] - sharp_px) / (plate_px - sharp_px);
    let expected_t = (mid_sigma - lo) / (level_1 - lo);
    assert!(
        (actual_t - expected_t).abs() < 1e-4,
        "expected linear lowest-plate blend {expected_t}, got {actual_t}"
    );

    // 2. Painter's-order rotated local vector capture preserves sub-window crop invariance
    //    and avoids double-masking clipped artboard boundaries.
    let (sin, cos) = (-22_f64).to_radians().sin_cos();
    let doc: crate::scene::Document = serde_json::from_value(json!({
        "schemaVersion": 19,
        "id": "d-rot-cap",
        "name": "rot-cap",
        "pages": [{"id": "p", "name": "p", "children": ["board"], "background": "#ffffff"}],
        "nodes": {
            "board": {
                "id": "board",
                "kind": "frame",
                "width": 192,
                "height": 144,
                "clip": true,
                "fills": [{"kind": "solid", "color": "#ffffff"}],
                "children": ["s0", "s1", "lens", "after"]
            },
            "s0": {
                "id": "s0",
                "kind": "rectangle",
                "width": 24,
                "height": 144,
                "transform": [1., 0., 0., 1., 0., 0.],
                "fills": [{"kind": "solid", "color": "#1a40cc"}]
            },
            "s1": {
                "id": "s1",
                "kind": "rectangle",
                "width": 24,
                "height": 144,
                "transform": [1., 0., 0., 1., 12., 0.],
                "fills": [{"kind": "solid", "color": "#ebd11f"}]
            },
            "lens": {
                "id": "lens",
                "kind": "rectangle",
                "width": 144,
                "height": 104,
                "transform": [cos, sin, -sin, cos, 9.76, 50.76],
                "fills": [{"kind": "solid", "color": "#ffffff", "opacity": 0.06}],
                "effects": [{
                    "kind": "background-blur",
                    "radius": 12,
                    "color": "#000000",
                    "sketchBackdrop": true,
                    "gradientBlur": {
                        "start": [0., 52.],
                        "end": [144., 52.],
                        "startCount": 0,
                        "endCount": 1,
                        "smooth": true,
                        "sketch": {
                            "shape": "linear",
                            "ellipse": 0.,
                            "stops": [{"offset": 0., "strength": 0.}, {"offset": 1., "strength": 1.}]
                        }
                    }
                }]
            },
            "after": {
                "id": "after",
                "kind": "rectangle",
                "width": 192,
                "height": 144,
                "transform": [1., 0., 0., 1., 0., 0.],
                "fills": [{"kind": "solid", "color": "#00ff00"}]
            }
        }
    }))
    .unwrap();
    let lens = &doc.nodes["lens"];
    let fx = lens.backdrop_effect().unwrap();
    let world = Transform([2. * cos, 2. * sin, -2. * sin, 2. * cos, 19.52, 101.52]);
    let rot = RotatedBackdrop::for_node(&doc, lens, fx, world).unwrap();
    let full_rect = Rect::new(0, 0, 288, 208);
    let mut full_out = Surface::new(full_rect).unwrap();
    assert!(capture_rotated_local_scene(
        &doc,
        lens,
        rot,
        full_rect,
        true,
        &mut full_out
    ));
    // Foreground sibling "after" (#00ff00) must be excluded from the backdrop capture.
    assert!(
        full_out.at(10, 10).0[1] < 0.9,
        "later sibling leaked into backdrop: {:?}",
        full_out.at(10, 10)
    );

    let sub_rect = Rect::new(4, 6, 48, 40);
    let mut sub_out = Surface::new(sub_rect).unwrap();
    assert!(capture_rotated_local_scene(
        &doc,
        lens,
        rot,
        sub_rect,
        true,
        &mut sub_out
    ));
    for y in sub_rect.y..sub_rect.bottom() {
        for x in sub_rect.x..sub_rect.right() {
            assert_eq!(
                sub_out.at(x, y),
                full_out.at(x, y),
                "crop mismatch at ({x}, {y})"
            );
        }
    }
}

fn fill_varied(surface: &mut Surface) {
    let w = surface.rect.w as usize;
    for y in 0..surface.rect.h as usize {
        for x in 0..w {
            surface.pixels[y * w + x] = Pixel([
                ((x * 37 + y * 19) % 251) as f32 / 250.,
                ((x * 11 + y * 43) % 241) as f32 / 240.,
                ((x * 29 + y * 7 + (x * y) % 53) % 239) as f32 / 238.,
                if (x + 3 * y) % 5 == 0 { 0.35 } else { 1. },
            ]);
        }
    }
}

fn varied_surface(rect: Rect) -> Surface {
    let mut surface = Surface::new(rect).unwrap();
    fill_varied(&mut surface);
    surface
}

fn varied_surface_in(rect: Rect, budget: &crate::memory::Budget) -> Surface {
    let mut surface = Surface::new_in(rect, budget).unwrap();
    fill_varied(&mut surface);
    surface
}

fn field_strength_reference(field: &Field, x: f32, y: f32) -> f32 {
    let project = |[a, b, c]: [f32; 3]| a.mul_add(x, b.mul_add(y, c));
    let along = project(field.along);
    let position = if field.radial {
        let across = project(field.across);
        (along * along + across * across).sqrt()
    } else {
        along
    }
    .clamp(0., 1.);
    let after = field.stops.partition_point(|stop| stop[0] <= position);
    if after == 0 {
        return field.stops[0][1];
    }
    let [low, strength] = field.stops[after - 1];
    let Some(&[high, end]) = field.stops.get(after) else {
        return strength;
    };
    strength + (end - strength) * ((position - low) / (high - low))
}

#[allow(clippy::too_many_arguments)]
fn apply_optical_plates_reference(
    mut output: Surface,
    original: &Surface,
    origin: Point,
    sigma: f32,
    clamp_edges: bool,
    byte: bool,
    field: &Field,
) -> Result<Surface, String> {
    let strongest = field.stops.iter().map(|stop| stop[1]).fold(0f32, f32::max);
    let levels = plate_sigmas(sigma * strongest, clamp_edges);
    let (w, h) = (output.rect.w as usize, output.rect.h as usize);
    let max_line = w.max(h);
    let _prefix = output.reserve_scratch::<[f64; 4]>(max_line + 1)?;
    let _line = output.reserve_scratch::<[f32; 4]>(max_line)?;
    let mut scratch = PlateScratch {
        prefix: vec![[0.; 4]; max_line + 1],
        original: vec![[0.; 4]; max_line],
    };
    let mut current = original.new_like(original.rect)?;
    let filter_words = levels
        .iter()
        .map(|level| {
            let radius = (4. * level * optical_scale(clamp_edges)).round() as usize;
            if radius <= 192 { 3 + radius } else { 2 }
        })
        .max()
        .unwrap_or(0);
    let _weights = output.reserve_scratch::<f32>(filter_words)?;
    let mut prev_sigma = 0f32;
    for &level in levels.iter().skip(1) {
        blur_uniform_plate(
            original,
            &mut current,
            &mut scratch,
            level,
            clamp_edges,
            byte,
        )?;
        let lo = if prev_sigma > 0. {
            prev_sigma
        } else {
            level * (0.7 / 1.5)
        };
        let interval = if prev_sigma > 0. {
            (level / lo).log2()
        } else {
            level - lo
        };
        for y in 0..h {
            crate::render_cancellation::checkpoint()?;
            for x in 0..w {
                let wx = output.rect.x as f32 + x as f32 + 0.5 + origin.x as f32;
                let wy = output.rect.y as f32 + y as f32 + 0.5 + origin.y as f32;
                let local = sigma * field_strength_reference(field, wx, wy);
                if local > lo {
                    let index = y * w + x;
                    if local >= level {
                        output.pixels[index] = current.pixels[index];
                    } else {
                        let t = if prev_sigma > 0. {
                            ((local / lo).log2() / interval).clamp(0., 1.)
                        } else {
                            ((local - lo) / interval).clamp(0., 1.)
                        };
                        output.pixels[index] =
                            Pixel(lerp4(output.pixels[index].0, current.pixels[index].0, t));
                    }
                }
            }
        }
        prev_sigma = level;
    }
    if byte {
        output.quantize_rgba8();
    }
    Ok(output)
}

fn apply_reference(
    source: Surface,
    params: &GradientBlurParameters,
    matrix: Transform,
    origin: Point,
    sigma: f64,
    clamp_edges: bool,
    byte: bool,
) -> Result<Surface, String> {
    if !sigma.is_finite() || !(0. ..=512.).contains(&sigma) {
        return Err("Sketch progressive blur sigma must be in [0,512]".into());
    }
    if source.rect.empty() || sigma == 0. {
        return Ok(source);
    }
    let guard = Rect::new(
        source.rect.x + origin.x.floor() as i32,
        source.rect.y + origin.y.floor() as i32,
        source.rect.w + 1,
        source.rect.h + 1,
    );
    let field = Field::new(params, matrix, guard)?;
    let sigma = sigma as f32;
    let strongest = field.stops.iter().map(|stop| stop[1]).fold(0f32, f32::max);
    if sigma * strongest * optical_scale(clamp_edges) <= 0.75 {
        return Ok(source);
    }
    let original = source.try_clone()?;
    apply_optical_plates_reference(source, &original, origin, sigma, clamp_edges, byte, &field)
}

fn assert_pixels_bit_equal(actual: &Surface, expected: &Surface, context: &str) {
    assert_eq!(actual.rect, expected.rect, "{context}: rect");
    assert_eq!(
        actual.pixels.len(),
        expected.pixels.len(),
        "{context}: length"
    );
    for (index, (a, b)) in actual.pixels.iter().zip(&expected.pixels).enumerate() {
        assert_eq!(
            a.0.map(f32::to_bits),
            b.0.map(f32::to_bits),
            "{context}: pixel {index}"
        );
    }
}

fn block_ledger_bytes(
    params: &GradientBlurParameters,
    matrix: Transform,
    rect: Rect,
    origin: Point,
    sigma: f32,
    clamp_edges: bool,
) -> usize {
    let guard = Rect::new(
        rect.x + origin.x.floor() as i32,
        rect.y + origin.y.floor() as i32,
        rect.w + 1,
        rect.h + 1,
    );
    let field = Field::new(params, matrix, guard).unwrap();
    let strongest = field.stops.iter().map(|stop| stop[1]).fold(0f32, f32::max);
    let levels = plate_sigmas(sigma * strongest, clamp_edges);
    let (w, h) = (rect.w as usize, rect.h as usize);
    let max_line = w.max(h);
    let filter_words = levels
        .iter()
        .map(|level| {
            let radius = (4. * level * optical_scale(clamp_edges)).round() as usize;
            if radius <= 192 { 3 + radius } else { 2 }
        })
        .max()
        .unwrap_or(0);
    // source + original clone + current surface, then scratch reservations.
    3 * w * h * std::mem::size_of::<Pixel>()
        + (max_line + 1) * std::mem::size_of::<[f64; 4]>()
        + max_line * std::mem::size_of::<[f32; 4]>()
        + filter_words * std::mem::size_of::<f32>()
}

#[test]
fn field_row_bases_match_scalar_strength_bits() {
    let mut linear = ramp(
        "linear",
        0.,
        &[[0., 0.05], [0.35, 1.], [0.7, 0.2], [1., 0.85]],
    );
    linear.start = [-11.3, 17.75];
    linear.end = [143.2, -29.4];
    let mut radial = ramp(
        "radial",
        0.55,
        &[[0., 0.2], [0.4, 1.], [0.75, 0.1], [1., 0.8]],
    );
    radial.start = [17.2, -8.4];
    radial.end = [-93.7, 51.9];
    let matrix = Transform([1.25, -0.22, 0.18, 0.91, 13.7, -5.2]);
    for params in [&linear, &radial] {
        let field = Field::new(params, matrix, Rect::new(-40, -30, 320, 240)).unwrap();
        for y in [-13.25f32, -0.5, 0., 7.75, 137.125] {
            let bases = field.row_bases(y);
            for x in [-19.7f32, 0., 0.25, 41.5, 211.375] {
                let expected = field_strength_reference(&field, x, y);
                assert_eq!(
                    field.strength(x, y).to_bits(),
                    expected.to_bits(),
                    "strength x={x} y={y}"
                );
                assert_eq!(
                    field.strength_with_bases(x, bases).to_bits(),
                    expected.to_bits(),
                    "row strength x={x} y={y}"
                );
            }
        }
    }
}

#[test]
fn optical_plate_cache_is_bit_exact_across_modes() {
    let configs = [
        (
            "negative-origin",
            Rect::new(0, 0, 11, 9),
            Point::new(-3.25, 2.5),
            Transform::default(),
            [-4., 6.],
            [10., 6.],
        ),
        (
            "negative-rect-rotated",
            Rect::new(-5, -3, 13, 10),
            Point::new(5.75, -4.25),
            Transform([0.94, 0.2, -0.2, 0.94, 1.5, -2.]),
            [-2., -2.],
            [18., -2.],
        ),
    ];
    let sigmas = [0.5, 4.5, 18., 64., 512.];
    for (config_name, rect, origin, matrix, linear_start, linear_end) in configs {
        for clamp_edges in [false, true] {
            for byte in [false, true] {
                let mut ramps = Vec::new();
                let mut steep = ramp("linear", 0., &[[0., 0.15], [0.45, 0.95], [1., 0.]]);
                steep.start = linear_start;
                steep.end = linear_end;
                ramps.push(("linear-steep", steep));

                let mut smooth = ramp(
                    "linear",
                    0.,
                    &[[0., 0.05], [0.3, 0.9], [0.65, 0.35], [1., 1.]],
                );
                smooth.start = linear_start;
                smooth.end = linear_end;
                ramps.push(("linear-smooth", smooth));

                let mut radial = ramp("radial", 1.4, &[[0., 0.2], [0.5, 1.], [1., 0.4]]);
                radial.start = [linear_start[0] + 7., linear_start[1]];
                radial.end = [linear_start[0] + 14., linear_start[1]];
                ramps.push(("radial", radial));

                let mut radial_sharp = ramp(
                    "radial",
                    0.6,
                    &[[0., 0.], [0.3, 0.85], [0.302, 0.08], [1., 1.]],
                );
                radial_sharp.start = [linear_start[0] + 6., linear_start[1]];
                radial_sharp.end = [linear_start[0] + 12., linear_start[1]];
                ramps.push(("radial-sharp-stop", radial_sharp));

                let mut constant = ramp("linear", 0., &[[0., 1.], [1., 1.]]);
                constant.start = linear_start;
                constant.end = linear_end;
                ramps.push(("constant", constant));

                for (ramp_name, params) in ramps {
                    for sigma in sigmas {
                        let context = format!(
                            "{config_name}/{ramp_name}/clamp={clamp_edges}/byte={byte}/sigma={sigma}"
                        );
                        let actual = apply(
                            varied_surface(rect),
                            &params,
                            matrix,
                            origin,
                            sigma,
                            clamp_edges,
                            byte,
                            false,
                        )
                        .unwrap();
                        let expected = apply_reference(
                            varied_surface(rect),
                            &params,
                            matrix,
                            origin,
                            sigma,
                            clamp_edges,
                            byte,
                        )
                        .unwrap();
                        assert_pixels_bit_equal(&actual, &expected, &context);
                    }
                }
            }
        }
    }
}

#[test]
fn optical_plate_cache_handles_unreferenced_tail_and_zero_edge_cases() {
    let mut params = ramp("linear", 0., &[[0., 0.], [1., 1.]]);
    params.start = [0., 4.];
    params.end = [192., 4.];
    let rect = Rect::new(0, 0, 9, 7);
    for (sigma, clamp_edges, byte) in [
        (1., false, false),
        (1., true, true),
        (64., false, true),
        (64., true, false),
    ] {
        for origin in [Point::default(), Point::new(-2.25, 3.5)] {
            let context =
                format!("tail sigma={sigma} clamp={clamp_edges} byte={byte} origin={origin:?}");
            let actual = apply(
                varied_surface(rect),
                &params,
                Transform::default(),
                origin,
                sigma,
                clamp_edges,
                byte,
                false,
            )
            .unwrap();
            let expected = apply_reference(
                varied_surface(rect),
                &params,
                Transform::default(),
                origin,
                sigma,
                clamp_edges,
                byte,
            )
            .unwrap();
            assert_pixels_bit_equal(&actual, &expected, &context);
        }
    }

    // sigma == 0, below-threshold sigma, and empty surfaces take the early exits.
    let source = varied_surface(rect);
    for sigma in [0., 0.5] {
        let actual = apply(
            source.try_clone().unwrap(),
            &params,
            Transform::default(),
            Point::default(),
            sigma,
            false,
            true,
            false,
        )
        .unwrap();
        let expected = apply_reference(
            source.try_clone().unwrap(),
            &params,
            Transform::default(),
            Point::default(),
            sigma,
            false,
            true,
        )
        .unwrap();
        assert_pixels_bit_equal(&actual, &expected, &format!("early sigma={sigma}"));
    }
    let empty_rect = Rect::new(0, 0, 0, 0);
    let actual = apply(
        varied_surface(empty_rect),
        &params,
        Transform::default(),
        Point::default(),
        12.,
        true,
        false,
        false,
    )
    .unwrap();
    let expected = apply_reference(
        varied_surface(empty_rect),
        &params,
        Transform::default(),
        Point::default(),
        12.,
        true,
        false,
    )
    .unwrap();
    assert_pixels_bit_equal(&actual, &expected, "empty surface");

    // All plate levels unreferenced: cancellation still fails closed, and a
    // non-cancelled call returns the original pixels bit-for-bit.
    let cancelled = crate::render_cancellation::with_probe(
        || true,
        || {
            apply(
                source.try_clone().unwrap(),
                &params,
                Transform::default(),
                Point::default(),
                1.,
                false,
                false,
                false,
            )
        },
    );
    assert_eq!(cancelled.err().expect("cancelled"), "PREVIEW_CANCELLED");
    let reference_cancelled = crate::render_cancellation::with_probe(
        || true,
        || {
            apply_reference(
                source.try_clone().unwrap(),
                &params,
                Transform::default(),
                Point::default(),
                1.,
                false,
                false,
            )
        },
    );
    assert_eq!(
        reference_cancelled.err().expect("cancelled"),
        "PREVIEW_CANCELLED"
    );
    let unchanged = apply(
        source.try_clone().unwrap(),
        &params,
        Transform::default(),
        Point::default(),
        1.,
        false,
        false,
        false,
    )
    .unwrap();
    assert_pixels_bit_equal(&unchanged, &source, "all unreferenced");
}

#[test]
fn optical_plate_cache_charges_budget_and_falls_back_bit_exact() {
    let mut params = ramp("linear", 0., &[[0., 0.05], [0.5, 1.], [1., 0.1]]);
    params.start = [0., 4.];
    params.end = [12., 4.];
    let rect = Rect::new(0, 0, 12, 9);
    let origin = Point::new(-1.25, 2.75);
    let matrix = Transform::default();
    let sigma = 18.;
    for (clamp_edges, byte) in [(false, false), (true, true)] {
        let baseline = block_ledger_bytes(&params, matrix, rect, origin, sigma as f32, clamp_edges);
        let cache = rect.w as usize * rect.h as usize * std::mem::size_of::<f32>();
        let expected = apply_reference(
            varied_surface(rect),
            &params,
            matrix,
            origin,
            sigma,
            clamp_edges,
            byte,
        )
        .unwrap();

        // Just below the cache reservation: old allocations fit, cache falls back.
        let budget = crate::memory::Budget::new(baseline + cache - 1);
        let actual = apply(
            varied_surface_in(rect, &budget),
            &params,
            matrix,
            origin,
            sigma,
            clamp_edges,
            byte,
            false,
        )
        .unwrap();
        assert_pixels_bit_equal(&actual, &expected, "small-budget fallback");
        let usage = budget.usage();
        assert_eq!(usage.rejections, 0, "fallback must not record a rejection");
        assert!(
            usage.peak_bytes <= baseline,
            "fallback peak {} exceeded baseline {baseline}",
            usage.peak_bytes
        );

        // Exact cache budget: the field cache is charged and released.
        let budget = crate::memory::Budget::new(baseline + cache);
        let actual = apply(
            varied_surface_in(rect, &budget),
            &params,
            matrix,
            origin,
            sigma,
            clamp_edges,
            byte,
            false,
        )
        .unwrap();
        assert_pixels_bit_equal(&actual, &expected, "cached budget");
        let usage = budget.usage();
        assert_eq!(usage.rejections, 0, "admitted cache must not reject");
        assert_eq!(
            usage.peak_bytes,
            baseline + cache,
            "field cache must be charged to the scratch ledger"
        );
    }
}
