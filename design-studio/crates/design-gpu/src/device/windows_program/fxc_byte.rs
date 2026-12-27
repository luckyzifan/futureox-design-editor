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

// Both linear byte slots are chosen only after checking the byte target.
// The coefficient, mask and opacity operations below the guard stay intact.
#[cfg(windows)]
pub(super) fn linear_mask(source: &mut String) -> Result<(), &'static str> {
    const MANAGED: &str = "if(u(60).x>0.5){result=mulRN4(paint,vec4<f32>(at(sourceA,p,u(1)).a));}";
    let (_, tail) = source.split_once("fn shade(").ok_or(INVALID)?;
    let (before, after) = tail.split_once(MANAGED).ok_or(INVALID)?;
    if !source.contains("const BYTE_SURFACE:bool=true;")
        || !before.ends_with("var result=paint*at(sourceA,p,u(1)).a;")
        || !after.starts_with("if(mode==16){result=result*u(4).z;")
    {
        return Err(INVALID);
    }
    let at = source.len() - after.len();
    source.replace_range(at - MANAGED.len()..at, "");
    Ok(())
}

// The device resolve has already removed the software raster entry. FXC
// expands the entire exact difference and FMA per channel. Keep one scalar
// operation, including clamp and byte rounding, inside the four-pass loop.
pub(super) fn compact_export(source: &mut String) -> Result<(), &'static str> {
    let (_, pass) = source
        .split_once("fn figmaSpatialResolve(")
        .ok_or(INVALID)?;
    let (_, pass) = pass.split_once('{').ok_or(INVALID)?;
    let (pass, _) = super::take_block(pass)?;
    if !pass
        .trim_start()
        .starts_with("return fxcDeviceFourPass(figmaDevicePair(")
        || !pass
            .trim_end()
            .ends_with("figmaDevicePair(sourceD,p,u(1)),false);")
        || !source.contains("const BYTE_SURFACE:bool=true;")
    {
        return Err(INVALID);
    }
    let (_, export) = source.split_once("fn figmaExportStep(").ok_or(INVALID)?;
    let (_, export) = export.split_once('{').ok_or(INVALID)?;
    let (body, _) = super::take_block(export)?;
    let original = [
        "if(software){return softwareBlendBytes(previous,softwareEncodeBytes(source),softwareEncodeByte(weight));}",
        "let dst:vec4<f32>=figmaExactByteValue(previous);",
        "let value:vec4<f32>=clamp(vec4<f32>(constantColorBlendRN(source.x,dst.x,weight),constantColorBlendRN(source.y,dst.y,weight),constantColorBlendRN(source.z,dst.z,weight),constantColorBlendRN(source.w,dst.w,weight)),vec4<f32>(0),vec4<f32>(1));",
        "return vec4<u32>(figmaEncodeUnorm8(value.x),figmaEncodeUnorm8(value.y),figmaEncodeUnorm8(value.z),figmaEncodeUnorm8(value.w));",
    ];
    if !body
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .eq(original)
    {
        return Err(INVALID);
    }
    let at = source.len() - export.len();
    source.replace_range(
        at..at + body.len(),
        "
 let dst=figmaExactByteValue(previous);
 var result=vec4<u32>(0u);
 for(var i=0u;i<min(u32(u(63).z),4u);i++){
  let value=clamp(constantColorBlendRN(source[i],dst[i],weight),0.,1.);
  let encoded=figmaEncodeUnorm8(value);
  result=select(result,vec4<u32>(encoded),vec4<bool>(i==0u,i==1u,i==2u,i==3u));
 }
 return result;
",
    );
    device_normalization(source)?;
    super::fxc_rounded_ops(source)
}

// After clamping each byte to alpha, four device taps contribute
// 0..=4080 Q4 units. Normalize against 255 * 16 in integer space.
// A high byte of 255 selects the next exponent. The numerator is
// strictly below 255 << 24, so adding 127 cannot overflow. Since the
// divisor is odd there is no halfway case. Fold the implicit leading
// bit into the exponent and select exact zero for the empty channel.
fn device_normalization(source: &mut String) -> Result<(), &'static str> {
    let (_, rest) = source
        .split_once("fn figmaNormalizeQ4(q:u32)->f32 {")
        .ok_or(INVALID)?;
    let (body, _) = super::take_block(rest)?;
    let original = [
        "if(q==0u){return 0.0;}",
        "let msb:u32=figmaMsb32(q);",
        "var exponent:i32=i32(msb)-8;",
        "if(msb>=7u){",
        "if(q>=(255u<<(msb-7u))){exponent=exponent+1;}",
        "}",
        "let numerator:u32=q<<u32(23-exponent);",
        "var significand:u32=numerator/255u;",
        "let remainder:u32=numerator%255u;",
        "if(remainder>=128u){significand=significand+1u;}",
        "let bits:u32=(u32(exponent+123)<<23u)|(significand-8388608u);",
        "return bitcast<f32>(bits);",
    ];
    if !body
        .lines()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .eq(original)
    {
        return Err(INVALID);
    }
    let start = source.len() - rest.len();
    source.replace_range(
        start..start + body.len(),
        "
 let msb=firstLeadingBit(q|1u);
 let aligned=q<<(31u-msb);
 let carry=select(0u,1u,aligned>=0xff000000u);
 let significand=((aligned>>carry)+127u)/255u;
 let bits=((msb+114u+carry)<<23u)+significand;
 return bitcast<f32>(select(0u,bits,q!=0u));
",
    );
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
    use super::super::{DEVICE_RESOLVE, FXC_LINEAR, FXC_LINEAR_MASKED};
    use super::backdrop;

    #[test]
    fn device_channels_share_one_exact_blend_only_on_fxc() {
        for (dx12, compiler) in [
            (true, Some("fxc")),
            (true, Some("dynamic-dxc")),
            (false, None),
        ] {
            let (programs, _, _) = sources(dx12, compiler, false).unwrap();
            for key in [24, DEVICE_RESOLVE] {
                let code = specialize(&programs.byte, 24, key).unwrap();
                let active = paint_source(&code).unwrap();
                let scalar = key == DEVICE_RESOLVE && compiler == Some("fxc");
                assert_eq!(
                    active.contains("constantColorBlendRN(source[i],dst[i],weight)"),
                    scalar
                );
                assert_eq!(active.contains("fn softwareBlendBytes("), !scalar);
                if scalar {
                    assert!(active.contains("let dst=figmaExactByteValue(previous);"));
                    assert!(active.contains("let aligned=q<<(31u-msb);"));
                    assert!(active.contains("let encoded=figmaEncodeUnorm8(value);"));
                    assert_eq!(active.matches("figmaDevicePair(source").count(), 4);
                }
                validate(&active);
            }
        }
    }

    #[test]
    fn device_q4_is_bit_exact_including_exponent_carries() {
        for q in 0..=4080u32 {
            let msb = (q | 1).ilog2();
            let aligned = q << (31 - msb);
            let carry = u32::from(aligned >= 0xff00_0000);
            let significand = ((aligned >> carry) + 127) / 255;
            let bits = ((msb + 114 + carry) << 23) + significand;
            let exact = (f64::from(q) / 4080.0) as f32;
            assert_eq!(if q == 0 { 0 } else { bits }, exact.to_bits(), "q={q}");
        }
    }

    #[test]
    fn byte_paths_fail_closed_on_changed_channel_or_mask() {
        let (programs, _, _) = sources(true, Some("fxc"), false).unwrap();
        for drift in [
            programs
                .byte
                .replace("if(remainder>=128u)", "if(remainder>128u)"),
            programs
                .byte
                .replace("figmaEncodeUnorm8(value.w)", "figmaEncodeUnorm8(value.y)"),
            programs
                .byte
                .replace("constantColorBlendRN(source.x,dst.x,weight)", "source.x"),
            programs.byte.replace(
                "figmaDevicePair(sourceD,p,u(1)),false);",
                "figmaDevicePair(sourceD,p,u(1)),true);",
            ),
        ] {
            assert!(specialize(&drift, 24, DEVICE_RESOLVE).is_err());
        }
        for (mode, key) in [(2, FXC_LINEAR), (16, FXC_LINEAR_MASKED)] {
            let code = specialize(&programs.byte, mode, key).unwrap();
            assert!(!code.contains("result=mulRN4(paint,"));
            assert!(code.contains(
                "var result=paint*at(sourceA,p,u(1)).a;if(mode==16){result=result*u(4).z;"
            ));
            assert!(code.contains("result=result*at(sourceC,p,u(3)).a;"));
            let drift = programs
                .byte
                .replace("result=mulRN4(paint,", "result=other(paint,");
            assert!(specialize(&drift, mode, key).is_err());
        }
    }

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
