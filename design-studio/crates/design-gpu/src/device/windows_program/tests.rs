use super::*;

#[test]
fn fxc_captured_spectrum_rounds_the_fused_tap_only_once() {
    for dispersion in [0., 0.001, 0.3, 1.] {
        let mut u = [-42.; 256];
        u[40] = dispersion;
        let before = u;
        prepare_glass_spectrum(&mut u, true);
        assert_eq!(u[..64], before[..64]);
        assert_eq!(u[97..], before[97..]);
        let mut weights = 0.0_f32;
        for tap in 0..8 {
            // Binary64 represents the small integer product and difference
            // exactly. The captured shader rounds only at the end of fmaRN.
            let t = (tap as f64 * f64::from(0.14285715_f32) - 0.5) as f32;
            let weight = 1.0 - (t * 2.0).abs();
            let row = 64 + 4 * tap;
            for (lane, offset) in [0.5, 0.0, -0.5].into_iter().enumerate() {
                let product = (f64::from(t + offset) * f64::from(dispersion)) as f32;
                assert_eq!(u[row + lane].to_bits(), (1.0 + product).to_bits());
            }
            assert_eq!(u[row + 3].to_bits(), weight.to_bits());
            weights += weight;
        }
        assert_eq!(u[96].to_bits(), weights.to_bits());
    }
}

pub(super) fn validate(shader: &str) {
    let parsed = naga::front::wgsl::parse_str(shader).unwrap();
    naga::valid::Validator::new(
        naga::valid::ValidationFlags::all(),
        naga::valid::Capabilities::all(),
    )
    .validate(&parsed)
    .unwrap();
}

#[test]
fn dx12_area_shares_only_the_interval_tail_and_keeps_exact_operations() {
    let (_, area, _) = sources(true, Some("fxc"), false).unwrap();
    let (_, dxc, _) = sources(true, Some("dynamic-dxc"), false).unwrap();
    let (_, vk, _) = sources(false, None, false).unwrap();
    let original = crate::dx12_shader::sources().unwrap().area;
    assert_eq!(dxc, area);
    assert!(original.contains("fn cvDifference("));
    assert!(!dxc.contains("fn cvDifference("));
    assert_eq!(vk, futureox_design_kernel::gpu::area_shader());
    assert_eq!(area.matches("min(u32(params.values[63].z),").count(), 4);
    let (_, planes) = area.split_once("fn areaPlanesFragment(").unwrap();
    assert!(!planes.contains("sampleCoverage4WithHeader("));
    assert_eq!(
        planes
            .matches("sampleCoverageWithHeader(pixel,plane,header)")
            .count(),
        1
    );
    assert!(!planes.contains("areaCoverage("));
    assert!(planes.contains("else{c=vec4<f32>(intervalCoverage(pixel,header));}"));
    assert_eq!(area.matches("intervalCoverage(pixel,header)").count(), 2);
    let (_, interval) = area.split_once("fn intervalCoverage(").unwrap();
    assert!(
        !take_block(interval.split_once('{').unwrap().1)
            .unwrap()
            .0
            .contains("sampleCoverage")
    );
    assert!(compact_area(&mut original.replace("header.x!=2.", "header.x!=3.")).is_err());
    assert!(
        compact_area(&mut original.replace(
            "c=sampleCoverage4WithHeader(pixel,header);",
            "c=vec4<f32>(1.);"
        ))
        .is_err()
    );
    for operation in [
        "sampleCoverageWithHeader(pixel,index,header)",
        "return sum*0.25;",
        "return cvProduct(x,y);",
        "sum=addRN(sum,cvScaled(width.xy,width.z+3u));",
    ] {
        assert!(area.contains(operation));
    }
    assert!(compact_area(&mut original.replace("row<8u;", "row<9u;")).is_err());
    validate(&area);
}

#[test]
fn scalar_glass_only_prepares_demanded_point_passes() {
    use super::super::{Rect, Surface};
    let layer = Surface {
        id: 1,
        rect: Rect::new(-7, 8, 64, 64),
    };
    let backdrop = Surface {
        id: 2,
        rect: Rect::new(0, 0, 1920, 1080),
    };
    let plans = |a, b, fill, normal| scalar_glass_passes(a, b, fill, normal).collect::<Vec<_>>();
    assert_eq!(
        plans(layer, backdrop, true, true),
        [(3, POINT_NORMAL), (25, POINT_REPLACE)]
    );
    assert_eq!(plans(layer, backdrop, false, true), [(25, POINT_REPLACE)]);
    assert_eq!(plans(layer, backdrop, true, false), [(3, POINT_NORMAL)]);
    assert!(plans(layer, backdrop, false, false).is_empty());
    let wide = Surface {
        rect: Rect::new(1_048_577, 0, 64, 64),
        ..layer
    };
    assert!(plans(wide, backdrop, true, true).is_empty());
    assert_eq!(plans(layer, wide, true, true), [(3, POINT_NORMAL)]);
}

#[test]
fn cache_separates_command_variants_and_rejects_unsafe_point_sampling() {
    let mut u = [0.; 256];
    assert_eq!(slot(0, &u), 0);
    u[240] = 1.;
    assert_eq!(slot(0, &u), POINT_COPY);
    assert_eq!(slot(3, &u), POINT_NORMAL);
    assert_eq!(slot(25, &u), POINT_REPLACE);
    u[17] = 2.;
    assert_eq!(slot(3, &u), POINT_OVER);
    assert_eq!(slot(25, &u), 25);
    for origin in [0.25, -0.5, 1048577., f32::INFINITY, f32::NAN] {
        u[4] = origin;
        assert_eq!(slot(0, &u), 0);
        assert_eq!(slot(3, &u), 3);
    }
    u[17] = 0.;
    assert_eq!(slot(3, &u), NORMAL);
    assert_eq!(slot(2, &u), SOLID);
    assert_eq!(slot(16, &u), SOLID_MASKED);
    u[28] = 1.;
    assert_eq!(slot(2, &u), GRADIENT);
    assert_eq!(slot(16, &u), GRADIENT_MASKED);
    u[199] = -1.;
    assert_eq!(slot(2, &u), 2);
    u[28] = 3.;
    assert_eq!(slot(16, &u), 16);
    assert_eq!(slot(8, &u), 8);
    u[42] = 1.;
    assert_eq!(slot(8, &u), EXACT_TEXTURE_NORMAL);
    assert_eq!(slot(34, &u), 34);
    u[46] = 3.;
    u[47] = 8.;
    assert_eq!(slot(34, &u), EXACT_ANALYTIC_GLASS);
    u[46] = 1.;
    assert_eq!(slot(8, &u), EXACT_TEXTURE);
    for flag in [0., 0.5, f32::NAN] {
        u[240] = flag;
        u[46] = 0.;
        assert_eq!(slot(8, &u), TEXTURE_NORMAL);
        assert_eq!(slot(34, &u), 34);
        u[46] = 1.;
        assert_eq!(slot(8, &u), TEXTURE);
    }
    u[43] = 1.;
    assert_eq!(slot(11, &u), GLASS);
    for mode in 0..=MAX_FLOAT_PAINT_MODE {
        assert!(slot(mode, &u) < SLOTS);
    }
}

#[test]
fn dispatch_is_bounded_and_keeps_the_selected_body() {
    let shader = futureox_design_kernel::gpu::VECTOR_SHADER;
    let shade = |src: &str| -> String {
        let body = src.split_once("COMPOSITOR_MODE>=0);").unwrap().1;
        take_block(body).unwrap().0.to_owned()
    };
    for mode in 0..=MAX_FLOAT_PAINT_MODE {
        let original = specialize(shader, mode, mode).unwrap();
        let compact = reachable::paint_source(&original).unwrap();
        validate(&compact);
        let selected = shade(&original);
        assert_eq!(shade(&compact), selected);
        assert!(!selected.contains("return materialTexture(p);"));
        assert_eq!(selected.contains("return analyticGlass(p);"), mode == 34);
        assert_eq!(
            selected.contains("return legacyTexture(p,true);"),
            mode == 8
        );
        assert_eq!(selected.contains("return linearGlass(p);"), mode == 11);
        assert_eq!(selected.contains("return motionBlurPixel(p);"), mode == 61);
        assert_eq!(
            selected.contains("return sketchLayerGaussian(p);"),
            mode == 98
        );
        assert_eq!(
            selected.contains("mode==2||mode==16"),
            matches!(mode, 2 | 16)
        );
    }
    assert!(specialize("fn shade(){", 0, 0).is_err());
    assert!(specialize(&shader.replace("let sketch=", "let renamed="), 2, SOLID).is_err());
    assert!(compact_samples(&mut String::new()).is_err());
    assert!(compact_filter(&mut String::new(), false).is_err());
    let point = specialize(shader, 3, POINT_NORMAL).unwrap();
    assert!(!point.contains("return blendRN(b,s,mode);"));
    assert!(point.contains("return bsCorner4(at(tex,base,r)"));
    assert!(
        specialize(shader, 3, NORMAL)
            .unwrap()
            .contains("return bsBilinear4(at(tex,base,r)")
    );
}

#[cfg(windows)]
#[test]
fn byte_glass_keeps_distinct_rounding_and_only_specializes_hardware_keys() {
    let mut u = [0.; 256];
    u[46] = 3.;
    u[47] = 8.;
    let source = futureox_design_kernel::gpu::BYTE_VECTOR_SHADER;
    for (capture, key) in [(0., LOCAL_BYTE_GLASS), (1., CAPTURED_BYTE_GLASS)] {
        u[48] = capture;
        assert_eq!(slot(34, &u), key);
        assert!(key < SLOTS);
        for (i, x) in [(48, 2.), (253, 1.), (46, 4.), (47, 7.), (240, 0.25)] {
            let mut other = u;
            other[i] = x;
            assert_eq!(slot(34, &other), 34);
        }
        let full = specialize(source, 34, key).unwrap();
        let used = reachable::paint_source(&full).unwrap();
        assert_eq!(used.contains("t=fmaRN(f32(tap)"), capture == 1.);
        assert_eq!(used.contains("divideRN(result.x,weights)"), capture == 0.);
        assert_eq!(used.contains("fn bytePairClamped("), capture == 1.);
        assert_eq!(used.contains("fn bytePairAt("), capture == 0.);
        assert!(used.contains("return figmaSampleQ8Pair("));
        assert!(used.contains("result=applyGlassTint(result);"));
        validate(&used);
        assert!(specialize(&source.replace("if(capturedSpectrum)", "if(true)"), 34, key).is_err());
    }
}

#[cfg(windows)]
#[test]
fn byte_gradient_prunes_only_unreachable_paths() {
    let mut u = [0.; 256];
    for (mode, key) in [(2, BYTE_GRADIENT), (16, BYTE_GRADIENT_MASKED)] {
        for kind in [1., 2., 4., 5.] {
            u[28] = kind;
            assert_eq!(slot(mode, &u), key);
            assert!(key < SLOTS);
            for (index, value) in [(199, -1.), (34, -1.), (240, 0.5), (28, 3.)] {
                let mut other = u;
                other[index] = value;
                assert_eq!(slot(mode, &other), mode);
            }
        }
        let shader = futureox_design_kernel::gpu::BYTE_VECTOR_SHADER;
        let full = specialize(shader, mode, key).unwrap();
        let used = reachable::paint_source(&full).unwrap();
        for retained in [
            "let t=gradientT(p,q,kind)",
            "gradientStopAlpha(hit-1u)",
            "colourMix(left.r,right.r,k)",
            "paint=round(rgba*opacity)/255.",
            "var result=paint*at(sourceA,p,u(1)).a",
        ] {
            assert!(used.contains(retained), "{retained}");
        }
        for absent in [
            "fn sketchGradientPaint(",
            "fn sketchPerceptual(",
            "fn linearImage(",
        ] {
            assert!(!used.contains(absent), "{absent}");
        }
        validate(&used);
        let drift = shader.replace(
            "if(sketch){paint=sketchGradientPaint(q);}",
            "if(sketch){paint=vec4<f32>(0);}",
        );
        assert!(specialize(&drift, mode, key).is_err());
    }
}

#[cfg(windows)]
#[test]
fn normal_backdrop_uses_a_distinct_key_without_changing_sampling_or_rounding() {
    let mut u = [0.; 256];
    for managed in [0., 1.] {
        u[240] = managed;
        for origin in [0., 0.375, -0.25, 1_048_577.] {
            u[4] = origin;
            u[17] = 0.;
            let expected = if managed == 1. && origin == 0. {
                POINT_REPLACE
            } else {
                NORMAL_REPLACE
            };
            assert_eq!(slot(25, &u), expected);
            for blend in [1., 12., 18., f32::NAN] {
                u[17] = blend;
                assert_eq!(slot(25, &u), 25);
            }
        }
    }
    for shader in [
        futureox_design_kernel::gpu::VECTOR_SHADER,
        futureox_design_kernel::gpu::BYTE_VECTOR_SHADER,
    ] {
        let normal = specialize(shader, 25, NORMAL_REPLACE).unwrap();
        let dynamic = specialize(shader, 25, 25).unwrap();
        let without_over = |text: &str| {
            let (before, body) = text.split_once("fn over(").unwrap();
            let (_, after) = take_block(body.split_once('{').unwrap().1).unwrap();
            format!("{before}{after}")
        };
        assert_eq!(without_over(&normal), without_over(&dynamic));
        let used = reachable::paint_source(&normal).unwrap();
        assert!(!used.contains("fn blendRN("));
        assert!(used.contains("return bsBilinear4(at(tex,base,r)"));
        assert!(dynamic.contains("return blendRN(b,s,mode);"));
        assert!(!normal.contains("return blendRN(b,s,mode);"));
        assert!(normal.contains("return bsBilinear4(at(tex,base,r)"));
    }
}

#[test]
fn float_material_slots_preserve_the_original_exact_taps_and_reject_drift() {
    let shader = futureox_design_kernel::gpu::VECTOR_SHADER;
    let sample = |text: &str| {
        let body = text
            .split_once("fn materialSample(")
            .unwrap()
            .1
            .split_once('{')
            .unwrap()
            .1;
        take_block(body).unwrap().0.to_owned()
    };
    let original = sample(shader);
    let (loads, branch) = original.split_once("if(u(60).x>0.5){").unwrap();
    let expected = format!("{loads}{}", take_block(branch).unwrap().0);
    for (mode, key) in [
        (8, EXACT_TEXTURE_NORMAL),
        (8, EXACT_TEXTURE),
        (34, EXACT_ANALYTIC_GLASS),
    ] {
        assert_eq!(sample(&specialize(shader, mode, key).unwrap()), expected);
        assert!(specialize(&shader.replace("if(u(60).x>0.5){", "if(false){"), mode, key).is_err());
    }
    for (mode, key) in [(8, TEXTURE_NORMAL), (8, TEXTURE), (34, 34)] {
        assert_eq!(sample(&specialize(shader, mode, key).unwrap()), original);
    }
}

#[test]
fn reachable_programs_keep_all_three_entries_and_only_relevant_helpers() {
    let shader = futureox_design_kernel::gpu::VECTOR_SHADER;
    let simple = specialize(shader, 2, SOLID).unwrap();
    let compact = reachable::paint_source(&simple).unwrap();
    assert!(compact.len() < simple.len() / 2);
    for entry in ["fn quad(", "fn fragment(", "fn fragmentPlanes("] {
        assert!(compact.contains(entry));
    }
    for unused in [
        "fn fragmentPlanesCopy(",
        "fn analyticGlass(",
        "fn materialTexture(",
    ] {
        assert!(!compact.contains(unused));
    }
    assert!(reachable::paint_source(&simple.replace("@vertex fn", "@vertex\nfn")).is_none());
    assert!(reachable::paint_source("fn shader(){}").is_none());
    assert!(reachable::paint_source(&format!("{simple}\nfn a(){{}} fn b(){{}}")).is_none());
    for (mode, key) in [(34, EXACT_ANALYTIC_GLASS), (8, EXACT_TEXTURE)] {
        let original = specialize(shader, mode, key).unwrap();
        let small = reachable::paint_source(&original).unwrap();
        assert!(small.contains("fn materialSample("));
        validate(&small);
    }
}

#[test]
fn device_resolve_keeps_the_four_original_device_samples() {
    let mut u = [0.; 256];
    assert_eq!(slot(24, &u), DEVICE_RESOLVE);
    for i in [240, 253] {
        for flag in [1., 0.5, f32::NAN] {
            u[i] = flag;
            assert_eq!(slot(24, &u), 24);
        }
        u[i] = 0.;
    }
    let shader = futureox_design_kernel::gpu::BYTE_VECTOR_SHADER;
    let source = specialize(shader, 24, DEVICE_RESOLVE).unwrap();
    let compact = reachable::paint_source(&source).unwrap();
    assert!(!compact.contains("softwareSpatialTaps("));
    assert!(!compact.contains("resolveFour("));
    assert_eq!(compact.matches("figmaDevicePair(source").count(), 4);
    assert!(
        specialize(
            &shader.replace("if(softwareRasterByte()){", "if(true){"),
            24,
            DEVICE_RESOLVE
        )
        .is_err()
    );
}

#[test]
fn fxc_device_resolve_uses_one_export_step_and_preserves_the_software_path() {
    for (dx12, compiler) in [
        (true, Some("fxc")),
        (true, Some("dynamic-dxc")),
        (false, None),
    ] {
        let (programs, _, _) = sources(dx12, compiler, false).unwrap();
        let code = specialize(&programs.byte, 24, DEVICE_RESOLVE).unwrap();
        let compact = reachable::paint_source(&code).unwrap();
        let fxc = compiler == Some("fxc");
        assert_eq!(compact.matches("figmaDevicePair(source").count(), 4);
        assert_eq!(compact.contains("fn fxcDeviceFourPass("), fxc);
        assert_eq!(
            compact.matches("=figmaExportStep(").count(),
            if fxc { 1 } else { 4 }
        );
        assert!(!programs.float.contains("fxcDeviceFourPass"));
        if fxc {
            for step in [
                "var color=d;",
                "color=a;weight=0.5;",
                "color=c;weight=bitcast<f32>(0x3eaaaaabu);",
                "color=b;weight=0.25;",
            ] {
                assert!(compact.contains(step));
            }
            assert!(
                programs
                    .byte
                    .contains("return figmaFourPass(softwareSpatialSample(")
            );
        }
        validate(&compact);
    }
    let mut changed = futureox_design_kernel::gpu::BYTE_VECTOR_SHADER
        .replace("result,b,0.25,software", "result,a,0.25,software");
    assert!(fxc_byte::prepare(&mut changed).is_err());
}

#[test]
fn ray_pair_requires_both_original_exact_calls() {
    let original = futureox_design_kernel::gpu::VECTOR_SHADER;
    let mut source = original.to_owned();
    compact_ray_pair(&mut source).unwrap();
    // Nested dynamic vector stores can fail during DX12 pipeline creation.
    assert!(source.contains("pair=select(pair,vec2<f32>(value),vec2<bool>(i==0u,i==1u));"));
    validate(&source);
    let mut drift = original.replace("vec4<f32>(a.w,b.w,c.w,d.w)", "vec4<f32>(a.x,b.w,c.w,d.w)");
    assert!(compact_ray_pair(&mut drift).is_err());
}

#[test]
fn only_fxc_float_materials_share_the_expensive_exact_calls() {
    let (fxc, _, filter) = sources(true, Some("fxc"), false).unwrap();
    assert!(filter.contains("bit:i32=i32(u(63).w)+4;"));
    assert!(!filter.contains("rgba[i]=rfChannel("));
    assert!(!fxc.float.contains("rgba[i]=bsBilinearWithWeights("));
    let compact =
        |mode, slot| reachable::paint_source(&specialize(&fxc.float, mode, slot).unwrap()).unwrap();
    #[cfg(windows)]
    for (key, expression) in [
        (LOCAL_BYTE_GLASS, "divideRN(result[i],weights)"),
        (CAPTURED_BYTE_GLASS, "fmaRN(value[i],weight,result[i])"),
    ] {
        let shader = specialize(&fxc.byte, 34, key).unwrap();
        let shader = reachable::paint_source(&shader).unwrap();
        assert!(shader.contains(expression));
        assert!(shader.contains("lane<min(u32(u(63).z),4u)"));
        validate(&shader);
    }
    let glass = compact(34, EXACT_ANALYTIC_GLASS);
    assert!(glass.contains("fn fxcExactGlass("));
    assert!(glass.contains("let spectrum=u(16u+tap);"));
    assert!(glass.contains("let weights = u(24).x;"));
    assert!(!glass.contains("mulRN(spectrum[channel],dispersion)"));
    let backdrop = compact(25, 25);
    assert!(backdrop.contains("lane<min(u32(u(63).z),4u)"));
    assert!(!backdrop.contains("addRN(a.x,b.x),addRN(a.y,b.y)"));
    assert!(!glass.contains("fn opticalRay("));
    assert!(glass.contains("divideRN(result[i],weights)"));
    assert!(glass.contains("fn bsBilinearWide("));
    assert!(!compact(34, 34).contains("fn fxcExactGlass("));
    let texture = compact(8, EXACT_TEXTURE_NORMAL);
    assert_eq!(texture.matches("materialSample(").count(), 2);
    assert_eq!(texture.matches("materialRoot5(").count(), 2);
    assert!(texture.contains("fn bsBilinearWide("));
    assert_eq!(texture.matches("matPowerCompare(").count(), 2);
    assert!(!texture.contains("matPowerCompareBits("));
    assert!(!fxc.byte.contains("fn fxcExactGlass("));
    let (dxc, _, filter) = sources(true, Some("dynamic-dxc"), false).unwrap();
    assert!(!dxc.float.contains("fn fxcExactGlass("));
    assert!(!filter.contains("bit:i32=i32(u(63).w)+4;"));
    let mut invalid = dxc.float.replace("var sharedRay:", "var other:");
    assert!(fxc_materials(&mut invalid).is_err());
}

#[test]
fn fxc_spectrum_matches_separately_rounded_binary32_taps() {
    // Pin bit patterns rather than a tolerance. Fusing tap * step - 0.5
    // or reversing the last four taps changes the exact filter weights.
    let rows = [
        [0, 0xbf000000, 0xbf800000, 0],
        [0x3e124924, 0xbeb6db6e, 0xbf5b6db7, 0x3e924924],
        [0x3e924925, 0xbe5b6db6, 0xbf36db6e, 0x3f124925],
        [0x3edb6db8, 0xbd924920, 0xbf124924, 0x3f5b6db8],
        [0x3f124925, 0x3d924928, 0xbedb6db6, 0x3f5b6db6],
        [0x3f36db6e, 0x3e5b6db8, 0xbe924924, 0x3f124924],
        [0x3f5b6db8, 0x3eb6db70, 0xbe124920, 0x3e924920],
        [0x3f800000, 0x3f000000, 0, 0],
    ];
    let mut u = [-42.; 256];
    for dispersion in [0., 0.001, 0.3, 1.] {
        u[40] = dispersion;
        let before = u;
        prepare_glass_spectrum(&mut u, false);
        assert_eq!(u[..64], before[..64]);
        assert_eq!(u[97..], before[97..]);
        let mut weights = 0.0_f32;
        for (tap, bits) in rows.into_iter().enumerate() {
            let [r, g, b, weight] = bits.map(f32::from_bits);
            let factors = [r, g, b].map(|x| (1. + x * dispersion).to_bits());
            let start = 64 + tap * 4;
            assert_eq!(
                [u[start], u[start + 1], u[start + 2]].map(f32::to_bits),
                factors
            );
            assert_eq!(u[start + 3].to_bits(), bits[3]);
            weights += weight;
        }
        assert_eq!(u[96].to_bits(), weights.to_bits());
    }
    let (dxc, _, _) = sources(true, Some("dynamic-dxc"), false).unwrap();
    for token in ["0.14285715", "mulRN(t,2.)", "mulRN(f32(channel),0.5)"] {
        let mut drift = dxc.float.replace(token, "0.25");
        assert!(fxc_materials(&mut drift).is_err());
    }
    let mut drift = dxc.float.replace("addRN(a.x,b.x)", "addRN(a.y,b.x)");
    assert!(compact_rounded_vectors(&mut drift).is_err());
}

#[test]
fn windows_shaders_validate_for_both_compilers_and_byte_and_float_surfaces() {
    let (other, _, _) = sources(false, None, false).unwrap();
    assert!(!other.float.contains("let lane=select(channel,3u,i==1u);"));
    for compiler in ["fxc", "dynamic-dxc", "static-dxc"] {
        let (mut programs, area, filter) = sources(true, Some(compiler), false).unwrap();
        let baseline = programs.float.clone();
        use wgpu::{Backend::{Dx12, Vulkan}, DeviceType::{DiscreteGpu, IntegratedGpu}};
        for (api, vendor, class) in [
            (Dx12, 0x8086, DiscreteGpu),
            (Dx12, 0x10de, IntegratedGpu),
            (Dx12, 0x1002, DiscreteGpu),
            (Vulkan, 0x10de, DiscreteGpu),
            (Vulkan, 0x8086, IntegratedGpu),
        ] {
            programs.specialize_dxc(api, vendor, class, Some(compiler)).unwrap();
            assert!(programs.float == baseline);
        }
        let (mut intel, _, _) = sources(true, Some(compiler), false).unwrap();
        intel.specialize_dxc(Dx12, 0x8086, IntegratedGpu, Some(compiler)).unwrap();
        programs.specialize_dxc(Dx12, 0x10de, DiscreteGpu, Some(compiler)).unwrap();
        if compiler == "dynamic-dxc" {
            // Keep the native short accumulator even on a cache miss.
            assert!(intel.float.contains("if(wordLimit==19u&&termCount==9u){"));
            assert!(intel.float != baseline);
            assert!(intel.float.contains("return fxcBackdrop(p);"));
            assert!(intel.float.contains("fn fxcExactGlass("));
            for (mode, key) in [(26, 26), (8, EXACT_TEXTURE_NORMAL), (34, EXACT_ANALYTIC_GLASS)] {
                let shader = specialize(&intel.float, mode, key).unwrap();
                let compact = reachable::paint_source(&shader).unwrap();
                validate(&compact);
            }
        } else {
            assert!(intel.float == baseline);
        }
        assert_eq!(programs.float == baseline, compiler == "fxc");
        assert!(programs.float.contains("return fxcBackdrop(p);"));
        assert!(programs.float.contains("let value=mulRN(a[lane],b[lane]);"));
        assert!(programs.float.contains("let lane=select(channel,3u,i==1u);"));
        let specialized = specialize(&programs.float, 8, EXACT_TEXTURE_NORMAL).unwrap();
        let compact = reachable::paint_source(&specialized).unwrap();
        assert_eq!(compact.matches("materialSample(").count(), 2);
        assert_eq!(compact.matches("materialRoot5(").count(), 2);
        assert!(programs.float.contains("fn fxcExactGlass("));
        validate(&area);
        validate(&filter);
        let float = programs.float.replace("\r\n", "\n").replace('\n', "\r\n");
        for (mode, key) in [
            (0, POINT_COPY),
            (2, SOLID),
            (2, GRADIENT),
            (3, POINT_NORMAL),
            (8, EXACT_TEXTURE_NORMAL),
            (8, EXACT_TEXTURE),
            (34, EXACT_ANALYTIC_GLASS),
            (8, TEXTURE_NORMAL),
            (8, TEXTURE),
            (11, GLASS),
            (12, 12),
            (25, POINT_REPLACE),
            #[cfg(windows)]
            (25, NORMAL_REPLACE),
            (31, 31),
            (34, 34),
        ] {
            let full = specialize(&float, mode, key).unwrap();
            validate(&full);
            validate(&reachable::paint_source(&full).unwrap());
        }
        for (mode, key) in [
            (2, 2),
            (16, SOLID_MASKED),
            (24, DEVICE_RESOLVE),
            #[cfg(windows)]
            (2, BYTE_GRADIENT),
            #[cfg(windows)]
            (16, BYTE_GRADIENT_MASKED),
            #[cfg(windows)]
            (34, LOCAL_BYTE_GLASS),
            #[cfg(windows)]
            (34, CAPTURED_BYTE_GLASS),
            #[cfg(windows)]
            (25, NORMAL_REPLACE),
            (3, NORMAL),
            (8, 8),
            (11, 11),
            (35, 35),
        ] {
            let full = specialize(&programs.byte, mode, key).unwrap();
            validate(&full);
            validate(&reachable::paint_source(&full).unwrap());
        }
    }
}
