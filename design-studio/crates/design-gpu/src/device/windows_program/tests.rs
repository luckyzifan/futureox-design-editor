use super::*;

fn validate(shader: &str) {
    let parsed = naga::front::wgsl::parse_str(shader).unwrap();
    naga::valid::Validator::new(
        naga::valid::ValidationFlags::all(),
        naga::valid::Capabilities::all(),
    )
    .validate(&parsed)
    .unwrap();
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
        let selected = shade(&specialize(shader, mode, mode).unwrap());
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
fn windows_shaders_validate_for_both_compilers_and_byte_and_float_surfaces() {
    for compiler in ["fxc", "dynamic-dxc"] {
        let (programs, area, filter) = sources(true, Some(compiler), false).unwrap();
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
            (34, 34),
        ] {
            validate(&specialize(&float, mode, key).unwrap());
        }
        for (mode, key) in [
            (2, 2),
            (16, SOLID_MASKED),
            (3, NORMAL),
            (8, 8),
            (11, 11),
            (35, 35),
        ] {
            validate(&specialize(&programs.byte, mode, key).unwrap());
        }
    }
}
