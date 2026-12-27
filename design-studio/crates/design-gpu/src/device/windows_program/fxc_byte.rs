//! DX12 FXC expands all four copies of the byte export arithmetic before
//! optimization. Keep one call in a uniform loop. Do not reassociate, average
//! planes, or accumulate in float: every step reads the preceding rounded bytes.
use super::INVALID;

// Frame::draw_region writes u(60).x from self.floating before choosing
// byte_paint_pipeline. Only that target reaches this specialization. Its
// sampler still needs the original fractional four taps, not bsBilinear4
// and the managed backdrop math which FXC would otherwise inline.
#[cfg(windows)]
pub(super) fn backdrop(
    mut shader: String,
    mode: usize,
    slot: usize,
) -> Result<String, &'static str> {
    if !matches!(
        (mode, slot),
        (3, super::NORMAL) | (25, super::NORMAL_REPLACE) | (26, 26)
    ) || !shader.contains("fn fxcDeviceFourPass(")
    {
        return Ok(shader);
    }
    if !shader.contains("const BYTE_SURFACE:bool=true;") {
        return Err(INVALID);
    }
    strip_managed(&mut shader, "fn shade(", "if(mode==")?;
    strip_managed(&mut shader, "fn smp(", "return bsBilinear4(")?;
    if mode != 26 {
        strip_managed(&mut shader, "fn over(", "return addRN4(")?;
    }
    Ok(shader)
}

#[cfg(windows)]
fn strip_managed(shader: &mut String, name: &str, expected: &str) -> Result<(), &'static str> {
    const GUARD: &str = "if(u(60).x>0.5){";
    let (_, function) = shader.split_once(name).ok_or(INVALID)?;
    let (_, function) = function.split_once('{').ok_or(INVALID)?;
    let (body, _) = super::take_block(function)?;
    let (prefix, rest) = body.split_once(GUARD).ok_or(INVALID)?;
    let (managed, tail) = super::take_block(rest)?;
    if !managed.trim_start().starts_with(expected)
        || tail.trim_start().starts_with("else")
        || tail.contains(GUARD)
    {
        return Err(INVALID);
    }
    let start = shader.len() - function.len() + prefix.len();
    shader.replace_range(start..start + GUARD.len() + managed.len() + 1, "");
    Ok(())
}

pub(super) fn prepare(source: &mut String) -> Result<(), &'static str> {
    let start = "return figmaFourPass(figmaDevicePair(";
    let steps = [
        "var result:vec4<u32>=figmaExportStep(vec4<u32>(0u),d,1.,software);",
        "result=figmaExportStep(result,a,0.5,software);",
        "result=figmaExportStep(result,c,bitcast<f32>(0x3eaaaaabu),software);",
        "result=figmaExportStep(result,b,0.25,software);",
        "if(software){return softwareByteValue(result);}",
        "return figmaExactByteValue(result);",
    ];
    let (_, original) = source.split_once("fn figmaFourPass(").ok_or(INVALID)?;
    let (_, original) = original.split_once('{').ok_or(INVALID)?;
    let (body, _) = super::take_block(original)?;
    if !body
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .eq(steps)
        || source.matches(start).count() != 1
        || !source.contains("figmaDevicePair(sourceD,p,u(1)),false);")
    {
        return Err(INVALID);
    }
    let at = source.find(start).ok_or(INVALID)?;
    source.replace_range(
        at..at + start.len(),
        "return fxcDeviceFourPass(figmaDevicePair(",
    );
    let offset = source.find("fn figmaSpatialResolve(").ok_or(INVALID)?;
    source.insert_str(
        offset,
        concat!(include_str!("../../dx12/fxc-byte-resolve.wgsl"), "\n"),
    );
    Ok(())
}

#[cfg(all(test, windows))]
mod tests {
    use super::super::{
        CAPTURED_BYTE_GLASS, LOCAL_BYTE_GLASS, NORMAL, NORMAL_REPLACE, reachable::paint_source,
        sources, specialize, tests::validate,
    };
    use super::backdrop;

    #[test]
    fn fxc_byte_backdrop_prunes_only_managed_paths() {
        for (dx12, compiler) in [
            (true, Some("fxc")),
            (true, Some("dynamic-dxc")),
            (false, None),
        ] {
            for point in [false, true] {
                let (programs, _, _) = sources(dx12, compiler, point).unwrap();
                for (mode, key) in [(3, NORMAL), (25, NORMAL_REPLACE), (26, 26)] {
                    let original = specialize(&programs.byte, mode, key).unwrap();
                    let selected = backdrop(original.clone(), mode, key).unwrap();
                    if compiler != Some("fxc") {
                        assert_eq!(selected, original);
                        continue;
                    }
                    assert!(original.contains("return bsBilinear4("));
                    let shader = paint_source(&selected).unwrap();
                    validate(&shader);
                    assert!(!shader.contains("fn bsBilinear4("));
                    assert!(!shader.contains("if(u(60).x>0.5){"));
                    assert!(shader.contains("return mix(mix(at(tex,base,r)"));
                    assert!(shader.contains("at(tex,base+vec2<f32>(1,1),r)"));
                    if mode == 26 {
                        assert!(shader.contains("let q=rotatedBackdropPoint(p);"));
                        assert!(shader.contains("round(smpBytes(sourceD,q,u(1)))"));
                        assert!(shader.contains("return floor((total+2.)*0.25)/255."));
                    } else {
                        assert!(shader.contains("if(s.a<=0.){return b;}if(b.a<=0.){return s;}"));
                        assert!(shader.contains("return s+b*(1.-s.a);"));
                        if mode == 25 {
                            assert!(shader.contains("-(dst-base)*extra"));
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn dynamic_blending_is_unchanged_and_layout_drift_is_rejected() {
        let (programs, _, _) = sources(true, Some("fxc"), false).unwrap();
        for mode in [3, 25] {
            let shader = specialize(&programs.byte, mode, mode).unwrap();
            assert_eq!(backdrop(shader.clone(), mode, mode).unwrap(), shader);
        }
        let normal = specialize(&programs.byte, 25, NORMAL_REPLACE).unwrap();
        for drift in [
            normal.replace("return bsBilinear4(", "return different("),
            normal.replace("if(u(60).x>0.5){", "if(u(60).x<0.5){"),
            normal.replace(
                "const BYTE_SURFACE:bool=true;",
                "const BYTE_SURFACE:bool=false;",
            ),
        ] {
            assert!(backdrop(drift, 25, NORMAL_REPLACE).is_err());
        }
    }

    #[test]
    fn only_specialized_fxc_byte_glass_uses_compact_scalar_rounding() {
        for (dx12, compiler) in [
            (true, Some("fxc")),
            (true, Some("dynamic-dxc")),
            (false, None),
        ] {
            let (programs, _, _) = sources(dx12, compiler, false).unwrap();
            assert!(!programs.byte.contains("fn fxcPack("));
            for key in [34, LOCAL_BYTE_GLASS, CAPTURED_BYTE_GLASS] {
                let shader = specialize(&programs.byte, 34, key).unwrap();
                let compact = compiler == Some("fxc") && key != 34;
                assert_eq!(shader.contains("fn fxcPack("), compact);
                assert_eq!(shader.contains("fn fxcJam("), compact);
                assert!(shader.contains("fn fmaRN("));
                validate(&paint_source(&shader).unwrap());
            }
        }
    }
}
